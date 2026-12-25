/**
 * 设置中心 CDP 端到端验收（真实 Blink + 真实打包产物，无网关）。
 *
 * 【设计意图 (Why)】设置页的问题从来不是"渲染不出来"，而是"看起来有、点了没用"：
 *   13 个占位导航、语言按钮零绑定、提供商卡片是 7 个硬编码字符串。
 *   静态单测能钉住结构与文案，但钉不住"点主题真的换肤、点语言真的换文案、
 *   没连网关时失败态真的可见"。这三条必须物理驱动。
 *
 * 【防范的历史坑 (Pitfall)】PR-3b 教训"测试全绿但截图全白方块"——凡触碰视觉必须出图，
 *   本测试把截图落盘 artifacts/verification/（不入 Git）。
 *
 * 【约束与规则 (Rules)】
 *   - 只经真实 DOM click 驱动，不直接调用内部函数；
 *   - 断言针对用户可观察的 DOM、文本与 documentElement 属性；
 *   - 截图目录不存在时自动创建，失败不阻断断言。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {
  ensureCdpTestPrerequisites,
  launchCdpBrowser,
  waitForCdpTarget,
} from './cdp-browser-launcher.mjs';

const RENDERER_ENTRY = 'packages/desktop/dist/renderer/index.html';

test('settings-center: 真实产物下的导航、换肤、语言与失败态（出图）', async (t) => {
  const rootDir = process.cwd();
  const browser = await ensureCdpTestPrerequisites(t, {
    rootDir,
    requiredArtifacts: [RENDERER_ENTRY],
  });
  if (!browser) return;

  const server = http.createServer((req, res) => {
    let reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (reqPath === '/') reqPath = `/${RENDERER_ENTRY}`;
    const filePath = path.join(rootDir, reqPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const mime = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.map': 'application/json',
      '.png': 'image/png',
      '.woff2': 'font/woff2',
    };
    res.writeHead(200, { 'Content-Type': mime[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const serverPort = server.address().port;

  const browserInstance = await launchCdpBrowser({
    executablePath: browser.executablePath,
    url: `http://127.0.0.1:${serverPort}/${RENDERER_ENTRY}`,
    windowSize: '1440,900',
    userDataDirPrefix: 'flux-settings-cdp',
  });

  let ws = null;
  t.after(async () => {
    try { server.close(); } catch {}
    await browserInstance.close(ws);
  });

  const pageTarget = await waitForCdpTarget({ cdpPort: browserInstance.cdpPort });
  const wsUrl = pageTarget.webSocketDebuggerUrl;
  assert.ok(wsUrl, 'CDP page target 必须可达');

  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });

  let msgId = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      const handler = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) handler.reject(new Error(JSON.stringify(data.error)));
      else handler.resolve(data.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`页面表达式异常: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
    }
    return result.result?.value;
  };
  const waitFor = async (expression, label, timeoutMs = 12000) => {
    const stop = Date.now() + timeoutMs;
    let last;
    while (Date.now() < stop) {
      last = await evaluate(expression);
      if (last) return last;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    throw new Error(`waitFor timeout: ${label}; last=${JSON.stringify(last)}`);
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await waitFor('Boolean(window.__fluxState && window.__fluxRender)', 'renderer 调试面');

  // 打开设置：走顶栏真实按钮，不直接改 state
  await waitFor('Boolean(document.getElementById("btn-open-settings"))', '顶栏设置入口');
  await evaluate('document.getElementById("btn-open-settings").click()');
  await waitFor('Boolean(document.querySelector("[data-testid=settings-dialog]"))', '设置弹窗出现');

  const navIds = await evaluate(
    'Array.from(document.querySelectorAll("[data-settings-section]")).map((node) => node.getAttribute("data-settings-section"))',
  );
  assert.deepEqual(navIds, ['general', 'appearance', 'gateway', 'projects', 'providers', 'agents', 'about']);

  const navText = await evaluate(
    'document.querySelector("[data-settings-section]").closest("nav").textContent',
  );
  assert.ok(!/OPENCHAMBER|Tunnels|Web Search|(?<!Flux )Hermes Cloud/i.test(navText), `导航不得残留竞品或旧品牌词: ${navText}`);

  const emojiFree = await evaluate(`(() => {
    const nav = document.querySelector('[data-settings-section]').closest('nav');
    const text = nav ? nav.textContent : '';
    return !/[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]/u.test(text);
  })()`);
  assert.equal(emojiFree, true, '导航图标不得是 emoji');
  const iconCount = await evaluate('document.querySelectorAll("[data-settings-section] svg").length');
  assert.equal(iconCount, 7, '每个导航项必须有一个 lucide SVG 图标');

  const settle = async () => {
    await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await new Promise((resolve) => setTimeout(resolve, 120));
  };
  const shotDir = path.resolve(rootDir, 'artifacts/verification');
  fs.mkdirSync(shotDir, { recursive: true });

  // 扁平排版断言取「外观」页的 SettingInset：设置默认落在通用页，而 ui-font 锚点只在外观页，
  // 不先真实点导航就会读到 null（历史遗留：旧断言在改版后一直因取空锚点而报 '' !== '0px'）。
  await evaluate('document.querySelector("[data-settings-section=appearance]").click()');
  await waitFor('Boolean(document.querySelector("[data-settings-anchor=ui-font]"))', '外观页挂载');

  // 验证全局 4px 栅格锁定（修复 1rem=13px 缩水）与扁平排版下设置页的零底色/零分隔线
  const readMatteLayoutMetrics = () => evaluate(`(() => {
    const dlg = document.querySelector('[data-testid=settings-dialog]');
    const aside = dlg?.querySelector('aside');
    const row = dlg?.querySelector('[data-settings-anchor="ui-font"]');
    const tray = row?.parentElement;
    const dlgCs = dlg ? getComputedStyle(dlg) : null;
    const trayCs = tray ? getComputedStyle(tray) : null;
    const asideCs = aside ? getComputedStyle(aside) : null;
    return {
      spacing: dlgCs ? dlgCs.getPropertyValue('--spacing').trim() : '',
      asideWidth: aside ? aside.getBoundingClientRect().width : 0,
      dialogBg: dlgCs ? dlgCs.backgroundColor : '',
      trayBg: trayCs ? trayCs.backgroundColor : '',
      trayBorderTop: trayCs ? trayCs.borderTopWidth : '',
      trayShadow: trayCs ? trayCs.boxShadow : '',
      asideBg: asideCs ? asideCs.backgroundColor : '',
      asideBorderRight: asideCs ? asideCs.borderRightWidth : '',
    };
  })()`);
  const isTransparent = (value) => /rgba\(0, 0, 0, 0\)|transparent/.test(value);

  await settle();
  const darkMetrics = await readMatteLayoutMetrics();
  assert.equal(darkMetrics.spacing, '4px', 'settings-dialog 必须命中全局 --spacing: 4px');
  assert.ok(
    Math.abs(darkMetrics.asideWidth - 224) <= 1,
    `左导航栏 w-56 必须还原为 224px 而非 182px，实际=${darkMetrics.asideWidth}`,
  );
  assert.equal(darkMetrics.trayBorderTop, '0px', 'SettingInset 不得有外框线');
  assert.equal(darkMetrics.trayShadow, 'none', 'SettingInset 不得有阴影');
  assert.ok(
    isTransparent(darkMetrics.trayBg),
    `扁平排版：SettingInset 必须零底色（静态区块不得与浮层拉开色差），实际=${darkMetrics.trayBg}`,
  );
  assert.ok(
    isTransparent(darkMetrics.asideBg),
    `扁平双栏：左栏必须与右内容区同底色（不得再有 bg-sidebar 第二层色块），实际=${darkMetrics.asideBg}`,
  );
  assert.equal(darkMetrics.asideBorderRight, '0px', '扁平双栏：左栏不得再有 border-r 竖线');
  assert.ok(darkMetrics.dialogBg.length > 0 && !isTransparent(darkMetrics.dialogBg), '弹窗必须持有唯一底色');

  const darkShot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(shotDir, 'settings-center-appearance-dark.png'), Buffer.from(darkShot.data, 'base64'));

  // 换肤：点真实皮肤卡，documentElement 必须立刻换 data-theme
  await evaluate('document.querySelector("[data-theme-option=obsidian-gold]").click()');
  await waitFor('document.documentElement.dataset.theme === "obsidian-gold" && document.querySelector("[data-theme-option=obsidian-gold]").getAttribute("aria-checked") === "true"', '先切到深色');
  const beforeTheme = await evaluate('document.documentElement.getAttribute("data-theme")');
  await evaluate('document.querySelector("[data-theme-option=jade-white]").click()');
  await waitFor('document.documentElement.getAttribute("data-theme") === "jade-white" && document.querySelector("[data-theme-option=jade-white]").getAttribute("aria-checked") === "true"', '切换皮肤到 jade-white');
  const afterTheme = await evaluate('document.documentElement.getAttribute("data-theme")');
  assert.notEqual(afterTheme, beforeTheme);
  const persisted = await evaluate('localStorage.getItem("hermes_flux_theme")');
  assert.equal(persisted, 'jade-white', '皮肤偏好必须落盘');

  await settle();
  const lightMetrics = await readMatteLayoutMetrics();
  assert.equal(lightMetrics.trayBorderTop, '0px', 'jade-white 下 SettingInset 不得有外框线');
  assert.ok(
    isTransparent(lightMetrics.trayBg),
    `jade-white 下 SettingInset 必须零底色，实际=${lightMetrics.trayBg}`,
  );
  assert.ok(
    isTransparent(lightMetrics.asideBg),
    `jade-white 下左栏必须与右内容区同底色，实际=${lightMetrics.asideBg}`,
  );

  // 语言：切到通用页通过下拉菜单切换语言后，导航与左栏文案必须实时同步
  await evaluate('document.querySelector("[data-settings-section=general]").click()');
  await waitFor('document.querySelector("[data-settings-anchor=language] #settings-language-select") !== null', '通用页语言下拉加载');
  const primary = await evaluate('navigator.languages[0] || navigator.language');
  const initial = /^zh-(?:hant|tw|hk|mo)/i.test(primary) ? 'zh-hant' : /^zh(?:$|[-_])/i.test(primary) ? 'zh' : /^ja(?:$|[-_])/i.test(primary) ? 'ja' : 'en';
  const langSelect = '#settings-language-select';
  await evaluate('window.__testRailInput = document.querySelector("#session-search-input"); true');
  const checkLocale = async (lang) => {
    const map = {
      zh: ['zh-CN', '简体中文', '外观', '搜索'],
      en: ['en-US', 'English', 'Appearance', 'Search'],
    };
    const [tag, endonym, nav, search] = map[lang];
    await waitFor(`
      document.documentElement.lang === "${tag}" &&
      document.querySelector("${langSelect}")?.textContent?.includes("${endonym}") &&
      document.querySelector("[data-settings-section=appearance]")?.textContent.trim() === "${nav}" &&
      document.querySelector("#session-search-input")?.placeholder === "${search}"
    `, `文档、下拉选中项、导航和已挂载左栏同步到 ${tag}`);
    assert.equal(await evaluate('window.__testRailInput === document.querySelector("#session-search-input")'), true);
  };
  if (initial === 'zh' || initial === 'en') {
    await checkLocale(initial);
  }
  const pickLanguage = async (endonym) => {
    await evaluate(`(() => {
      const sel = document.querySelector("${langSelect}");
      sel?.focus();
      sel?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await waitFor(`[...document.querySelectorAll('[role="menuitemradio"]')].some(el => el.textContent?.includes("${endonym}"))`, `语言下拉选项 ${endonym}`);
    await evaluate(`(() => {
      const item = [...document.querySelectorAll('[role="menuitemradio"]')].find(el => el.textContent?.includes("${endonym}"));
      item?.click();
    })()`);
  };
  const sequence = initial === 'zh'
    ? [['en', 'English'], ['ja', '日本語'], ['zh', '简体中文']]
    : [['zh', '简体中文'], ['ja', '日本語'], ['en', 'English'], ['zh', '简体中文']];
  for (const [lang, endonym] of sequence) {
    await pickLanguage(endonym);
    if (lang === 'zh' || lang === 'en') {
      await checkLocale(lang);
    } else {
      await waitFor(`
        document.documentElement.lang === "ja-JP" &&
        document.querySelector("${langSelect}")?.textContent?.includes("${endonym}")
      `, `文档与下拉选中项同步到 ja-JP`);
      assert.equal(await evaluate('window.__testRailInput === document.querySelector("#session-search-input")'), true);
    }
    assert.equal(await evaluate('localStorage.getItem("hermes_flux_lang")'), lang);
  }
  await evaluate('delete window.__testRailInput');

  // 提供商页：没有网关时必须出现显式失败告警（role="alert"），而不是空屏或假卡片
  await evaluate('document.querySelector("[data-settings-section=providers]").click()');
  const providerAlert = await waitFor(
    'document.querySelector("[data-testid=settings-dialog] [role=alert]")?.textContent?.trim() || ""',
    '提供商失败态可见',
  );
  assert.ok(providerAlert.includes('尚未连接网关'), `未连网关时必须显式提示尚未连接网关，实际=${providerAlert}`);
  const alertBorderTop = await evaluate(
    'getComputedStyle(document.querySelector("[data-testid=settings-dialog] [role=alert]").parentElement).borderTopWidth',
  );
  assert.equal(alertBorderTop, '0px', '提供商失败提示条不得保留盒中盒边框');
  const providersPanel = await evaluate('document.body.textContent');
  assert.ok(!/jev|agnes-ai|magpie/i.test(providersPanel), '不得出现硬编码的假提供商');

  // 网关页：空态入口 + Cloud 卡片合并于统一网关页，无独立 cloud 导航项；点“添加本地/直连网关”可进入连接表单
  await evaluate('document.querySelector("[data-settings-section=gateway]").click()');
  await waitFor('Boolean(document.querySelector("[data-testid=gateway-settings-panel]"))', '网关设置面板出现');
  assert.equal(await evaluate('Boolean(document.getElementById("settings-gateway-profile"))'), false, '网关页不应暴露默认 Profile 配置项');
  assert.equal(await evaluate('Boolean(document.querySelector("[data-settings-section=cloud]"))'), false, '导航栏不应再单独出现 cloud 分区');
  assert.equal(await evaluate('Boolean(document.querySelector("[data-testid=gateway-cloud-pitch-card], [data-testid=gateway-cloud-signedin-card], [data-testid=gateway-cloud-checking-card]"))'), true, '网关页应展示云端账号');
  assert.equal(await evaluate(`(() => {
    const first = document.querySelector('[data-testid="gateway-list"], [data-testid="gateway-empty-list"], #settings-gateway-url');
    const cloud = document.querySelector('[data-settings-anchor="cloud-account"]');
    return Boolean(first && cloud && (cloud.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)
      && cloud.getBoundingClientRect().height > 0 && cloud.getBoundingClientRect().bottom <= first.getBoundingClientRect().top);
  })()`), true, '先展示云端账号，再展示已保存网关或空态');
  await waitFor('Boolean(document.querySelector("[data-testid=gateway-empty-add-direct-btn]") || document.getElementById("settings-gateway-url"))', '直连网关入口或表单出现');

  // 截图留证。headless 截图可能返回上一帧，必须先等两帧 rAF + 一次样式提交，
  // 否则会拍到"内容已切换、导航高亮还没重绘"的中间态（实测踩到）。
  await settle();
  const navState = await evaluate(
    'Array.from(document.querySelectorAll("[data-settings-section]")).filter((n) => n.getAttribute("aria-current") === "page").map((n) => n.getAttribute("data-settings-section"))',
  );
  assert.deepEqual(navState, ['gateway'], '导航高亮必须与右侧面板同步，不能停在上一项');

  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(shotDir, 'settings-center-connection.png'), Buffer.from(shot.data, 'base64'));

  await evaluate('document.querySelector("[data-settings-section=appearance]").click()');
  await waitFor('document.querySelector("[data-settings-section=appearance]").getAttribute("aria-current") === "page"', '切到外观');
  await settle();
  const shot2 = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(shotDir, 'settings-center-appearance.png'), Buffer.from(shot2.data, 'base64'));

  // 叠层物理证明：ConfirmModal 覆盖在 SettingsModal 上时，焦点不得被 FocusScope 抢走，真实鼠标点击/Esc 仅关顶层确认窗
  await evaluate(`(() => {
    window.__confirmOutcome = '';
    window.__fluxState.confirmModal = {
      title: '停用提供商',
      message: '确认停用？',
      isDanger: true,
      onConfirm: () => { window.__confirmOutcome = 'ok'; },
      onCancel: () => { window.__confirmOutcome = 'cancel'; },
    };
    window.__fluxRender();
  })()`);
  await waitFor('Boolean(document.getElementById("flux-confirm-modal-overlay"))', 'ConfirmModal 叠在设置页上方');
  await settle();
  const activeBeforeEnter = await evaluate('document.activeElement?.id || ""');
  assert.equal(activeBeforeEnter, 'btn-confirm-modal-cancel', 'Radix FocusScope 不得把焦点抢回设置窗');

  // 对取消按钮发送冒泡 Enter（应让位给按钮点击而非误触 handleGlobalEnter -> ok）
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))');
  assert.notEqual(await evaluate('window.__confirmOutcome'), 'ok', '取消按钮聚焦时 Enter 不得误触危险确认');

  // 真实鼠标点击取消按钮（触发完整的 pointerdown -> mouseup -> deferred click），验证不穿透关闭设置页
  const cancelBox = await evaluate(`(() => {
    const r = document.getElementById('btn-confirm-modal-cancel').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cancelBox.x, y: cancelBox.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cancelBox.x, y: cancelBox.y, button: 'left', clickCount: 1 });
  await waitFor('!document.getElementById("flux-confirm-modal-overlay")', '鼠标点击取消关闭 ConfirmModal');
  await settle();
  assert.equal(await evaluate('window.__confirmOutcome'), 'cancel');
  assert.ok(await evaluate('Boolean(document.querySelector("[data-testid=settings-dialog]"))'), '点击 ConfirmModal 不得穿透关闭设置页');

  // 再次打开 ConfirmModal，按 Esc 仅关闭 ConfirmModal，底层设置页保持开启
  await evaluate(`(() => {
    window.__confirmOutcome = '';
    window.__fluxState.confirmModal = {
      title: '停用提供商',
      message: '确认停用？',
      isDanger: true,
      onConfirm: () => { window.__confirmOutcome = 'ok'; },
      onCancel: () => { window.__confirmOutcome = 'cancel'; },
    };
    window.__fluxRender();
  })()`);
  await waitFor('Boolean(document.getElementById("flux-confirm-modal-overlay"))', '二次打开 ConfirmModal');
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
  await waitFor('!document.getElementById("flux-confirm-modal-overlay")', 'Esc 仅关闭顶层 ConfirmModal');
  await settle();
  assert.equal(await evaluate('window.__confirmOutcome'), 'cancel');
  assert.ok(await evaluate('Boolean(document.querySelector("[data-testid=settings-dialog]"))'), 'Esc 关 ConfirmModal 后底层设置页不得被连带关闭');

  // Esc 关闭
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
  await waitFor('!document.querySelector("[data-testid=settings-dialog]")', 'Esc 关闭设置');

  const pageErrors = await evaluate('Array.isArray(window.__fluxState.messages)');
  assert.equal(pageErrors, true, '页面状态必须仍然可读（无崩溃）');
});
