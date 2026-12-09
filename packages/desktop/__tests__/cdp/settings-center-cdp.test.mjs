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
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const RENDERER_ENTRY = 'packages/desktop/dist/renderer/index.html';

test('settings-center: 真实产物下的导航、换肤、语言与失败态（出图）', async (t) => {
  const browserPath = BROWSER_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!browserPath) {
    t.skip('未找到 Edge/Chrome');
    return;
  }
  const rootDir = process.cwd();
  if (!fs.existsSync(path.join(rootDir, RENDERER_ENTRY))) {
    t.skip('renderer 产物缺失，先 npm run build');
    return;
  }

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

  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const cdpPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const userDataDir = path.resolve(os.tmpdir(), `flux-settings-cdp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  const proc = spawn(browserPath, [
    `--remote-debugging-port=${cdpPort}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1440,900',
    `http://127.0.0.1:${serverPort}/${RENDERER_ENTRY}`,
  ], { stdio: 'ignore' });

  let ws = null;
  t.after(async () => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' }));
        await new Promise((resolve) => setTimeout(resolve, 400));
        ws.close();
      }
    // gate-degrade: 收尾阶段的浏览器关闭失败不应让已完成的断言变成失败
    } catch {}
    try { proc.kill(); } catch {}
    try { server.close(); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  });

  let wsUrl = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !wsUrl) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
        if (page) wsUrl = page.webSocketDebuggerUrl;
      }
    // gate-degrade: 浏览器启动期 devtools 端口尚未监听，轮询重试是预期路径
    } catch {}
    if (!wsUrl) await new Promise((resolve) => setTimeout(resolve, 200));
  }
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
  assert.deepEqual(navIds, ['general', 'appearance', 'gateway', 'cloud', 'projects', 'providers', 'agents', 'about']);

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
  assert.equal(iconCount, 8, '每个导航项必须有一个 lucide SVG 图标');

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
  const beforeTheme = await evaluate('document.documentElement.getAttribute("data-theme")');
  await evaluate('document.querySelector("[data-theme-option=ayu-light]").click()');
  await waitFor('document.documentElement.getAttribute("data-theme") === "ayu-light"', '切换皮肤到 ayu-light');
  const afterTheme = await evaluate('document.documentElement.getAttribute("data-theme")');
  assert.notEqual(afterTheme, beforeTheme);
  const persisted = await evaluate('localStorage.getItem("hermes_flux_theme")');
  assert.equal(persisted, 'ayu-light', '皮肤偏好必须落盘');

  await settle();
  const lightMetrics = await readMatteLayoutMetrics();
  assert.equal(lightMetrics.trayBorderTop, '0px', 'ayu-light 下 SettingInset 不得有外框线');
  assert.ok(
    isTransparent(lightMetrics.trayBg),
    `ayu-light 下 SettingInset 必须零底色，实际=${lightMetrics.trayBg}`,
  );
  assert.ok(
    isTransparent(lightMetrics.asideBg),
    `ayu-light 下左栏必须与右内容区同底色，实际=${lightMetrics.asideBg}`,
  );

  // 语言：切到通用页点 English 后导航文案必须真的变成英文
  await evaluate('document.querySelector("[data-settings-section=general]").click()');
  await waitFor('document.querySelector("[data-settings-anchor=language]") !== null', '通用页加载');
  await evaluate('document.querySelector("[data-segmented-value=en]").click()');
  await waitFor(
    'document.querySelector("[data-settings-section=appearance]").textContent.trim() === "Appearance"',
    '导航文案切到英文',
  );
  const langPersisted = await evaluate('localStorage.getItem("hermes_flux_lang")');
  assert.equal(langPersisted, 'en');
  assert.equal(await evaluate('document.documentElement.lang'), 'en-US');

  // 切回中文，避免影响后续截图与断言
  await evaluate('document.querySelector("[data-segmented-value=zh]").click()');
  await waitFor(
    'document.querySelector("[data-settings-section=appearance]").textContent.trim() === "外观"',
    '导航文案切回中文',
  );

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

  // 网关页：表单与状态必须真实可见
  await evaluate('document.querySelector("[data-settings-section=gateway]").click()');
  await waitFor('Boolean(document.getElementById("settings-gateway-url"))', '连接表单出现');
  assert.equal(await evaluate('Boolean(document.getElementById("settings-gateway-profile"))'), false, '网关页不应暴露默认 Profile 配置项');

  // Cloud 页：独立的 Hermes Flux Cloud 分区，支持邮箱验证码登录与扁平排版
  await evaluate('document.querySelector("[data-settings-section=cloud]").click()');
  await waitFor('Boolean(document.querySelector("[data-testid=cloud-settings-panel]"))', 'Cloud 设置面板出现');
  const cloudSurfaceCount = await evaluate('document.querySelectorAll("[data-testid=cloud-settings-panel] [data-atom=surface]").length');
  assert.equal(cloudSurfaceCount, 0, 'Cloud 面板必须保持扁平无高亮框');
  await evaluate('document.querySelector("[data-settings-section=gateway]").click()');
  await waitFor('Boolean(document.getElementById("settings-gateway-url"))', '切回网关连接页');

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
