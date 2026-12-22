import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import esbuild from 'esbuild';
import {
  ensureCdpTestPrerequisites,
  launchCdpBrowser,
  waitForCdpTarget,
} from './cdp-browser-launcher.mjs';

test('Hermes Flux Core Delivery - Real Headless Browser CDP Physical Acceptance Test', async (t) => {
  const browser = await ensureCdpTestPrerequisites(t);
  if (!browser) return;

  // 0. 现场打包渲染器：壳层与左轨依赖 react，浏览器无法解析裸模块说明符
  const bundleOut = path.resolve('packages/desktop/__tests__/cdp/.tmp/e2e-entry.js');
  fs.mkdirSync(path.dirname(bundleOut), { recursive: true });
  await esbuild.build({
    entryPoints: [path.resolve('packages/ui/__tests__/cdp/e2e-entry.mjs')],
    outfile: bundleOut,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });

  // 1. Static HTTP Server for zero-CORS ES module importing
  const rootDir = path.resolve('.');
  const server = http.createServer((req, res) => {
    let reqPath = decodeURIComponent(req.url?.split('?')[0] || '/');
    if (reqPath === '/') reqPath = '/packages/desktop/__tests__/cdp/e2e-acceptance-harness.html';
    const filePath = path.join(rootDir, reqPath);

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
    };
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const serverPort = server.address().port;

  // 2. Launch browser in Headless Mode with remote debugging port
  const browserInstance = await launchCdpBrowser({
    executablePath: browser.executablePath,
    url: `http://127.0.0.1:${serverPort}/packages/desktop/__tests__/cdp/e2e-acceptance-harness.html`,
    userDataDirPrefix: 'edge-cdp-accept',
  });

  let ws = null;

  t.after(async () => {
    try { server.close(); } catch {}
    await browserInstance.close(ws);
  });

  // 3. Connect CDP WebSocket
  const pageTarget = await waitForCdpTarget({
    cdpPort: browserInstance.cdpPort,
    predicate: (target) => target.url.includes('e2e-acceptance-harness.html'),
  });
  assert.ok(pageTarget, 'Must find exact page target');
  const wsUrl = pageTarget.webSocketDebuggerUrl;

  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let msgId = 1;
  const cdpCall = (method, params = {}) => {
    return new Promise((resolve, reject) => {
      const id = msgId++;
      const timeout = setTimeout(() => {
        reject(new Error(`CDP method ${method} timed out after 5000ms`));
      }, 5000);

      const handler = (evt) => {
        const data = JSON.parse(evt.data);
        if (data.id === id) {
          clearTimeout(timeout);
          ws.removeEventListener('message', handler);
          if (data.error) reject(new Error(data.error.message || JSON.stringify(data.error)));
          else resolve(data.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  // Wait for application mount & render
  for (let i = 0; i < 30; i++) {
    try {
      const check = await cdpCall('Runtime.evaluate', {
        expression: `Boolean(window.cdpApp && document.getElementById('flux-station-rail'))`,
        returnByValue: true,
      });
      if (check.result.value === true) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }

  await t.test('1. CDP 物理验证: 顶栏纯净骨架与分组左轨纯净架构渲染', async () => {
    const res = await cdpCall('Runtime.evaluate', {
      expression: `(() => {
        const titlebar = document.querySelector('.flux-titlebar');
        const badge = document.querySelector('.session-workspace-badge');
        const leftRail = document.getElementById('flux-left-rail');
        const toggleLeftRailBtn = document.getElementById('toggle-left-rail-btn');
        const settingsBtn = document.getElementById('btn-open-settings');
        const searchInput = document.getElementById('session-search-input');
        const botRow = document.querySelector('.rail-grouped-bot-row');
        const botTrigger = document.getElementById('rail-bots-accordion-trigger');
        return {
          hasTitlebar: Boolean(titlebar),
          hasBadge: Boolean(badge),
          hasLeftRail: Boolean(leftRail),
          hasToggleLeftRailBtn: Boolean(toggleLeftRailBtn),
          hasSettingsBtn: Boolean(settingsBtn),
          hasSearchInput: Boolean(searchInput),
          hasBotRow: Boolean(botRow),
          hasGroupedBotsTrigger: Boolean(botTrigger),
        };
      })()`,
      returnByValue: true,
    });

    const info = res.result.value;
    assert.equal(info.hasTitlebar, true, '顶栏必须真实渲染（生产 React 版 .flux-titlebar）');
    // 顶栏 Workspace 徽章随字符串模板整体下线：生产 React 顶栏不承载该身份面，回归即双重真值。
    assert.equal(info.hasBadge, false, '顶栏严禁渲染已下线的 Workspace 徽章');
    assert.equal(info.hasLeftRail, true, '左侧栏 #flux-left-rail 必须渲染');
    assert.equal(info.hasToggleLeftRailBtn, true, '顶栏折叠左轨按钮 #toggle-left-rail-btn 必须渲染');
    assert.equal(info.hasSettingsBtn, true, '顶栏设置按钮 #btn-open-settings 必须渲染');
    assert.equal(info.hasSearchInput, true, '分组左轨搜索框 #session-search-input 必须渲染');
    assert.equal(info.hasBotRow, true, '分组左轨必须渲染智能体条目行');
    assert.equal(info.hasGroupedBotsTrigger, true, '分组左轨必须渲染智能体分组折叠头');
  });

  await t.test('2. CDP 物理验证: 工具执行卡片命令实时高亮与杜绝 [object Object]', async () => {
    const res = await cdpCall('Runtime.evaluate', {
      expression: `(() => {
        const card = document.querySelector('details.conv-package[data-status="running"]');
        const summary = card?.querySelector('summary');
        const cmdBadge = summary?.querySelector('.conv-package__cmd');
        const allText = card?.textContent ?? '';
        const initiallyOpen = card?.open;
        summary?.click();
        const manuallyOpened = card?.open;
        summary?.click();
        return {
          hasCard: Boolean(card),
          hasCmdBadge: Boolean(cmdBadge),
          cmdText: cmdBadge ? cmdBadge.textContent.trim() : '',
          hasObjectObject: allText.includes('[object Object]'),
          initiallyOpen, manuallyOpened, closedAgain: card?.open === false
        };
      })()`,
      returnByValue: true,
    });

    const info = res.result.value;
    assert.equal(info.hasCard, true, '多工具调用必须渲染执行打包卡片');
    assert.equal(info.hasCmdBadge, true, '正在执行时头部必须渲染活动命令 Badge');
    assert.ok(info.cmdText.includes('npm test'), '活动命令必须展示具体命令字符串');
    assert.equal(info.hasObjectObject, false, '严禁泄露 [object Object] 裸字符');
    assert.equal(info.initiallyOpen, false, '工具运行中只更新摘要，卡片应默认折叠');
    assert.equal(info.manuallyOpened, true, '点击摘要可以展开运行中的工具');
    assert.equal(info.closedAgain, true, '再次点击摘要可以收起工具');
  });

  await t.test('3. CDP 物理验证: 群聊原地行内重命名 (inline rename)', async () => {
    const res = await cdpCall('Runtime.evaluate', {
      expression: `(() => {
        window.cdpApp.editingGroupRoomId = 'room-1';
        window.cdpApp.render();
        const input = document.getElementById('rail-group-rename-input-room-1');
        const confirmBtn = document.querySelector('.btn-confirm-group-rename');
        const cancelBtn = document.querySelector('.btn-cancel-group-rename');
        if (input) input.value = '全链路高可用研讨群';
        if (confirmBtn) confirmBtn.click();
        const updatedGroup = window.cdpApp.groupRooms.find(g => g.roomId === 'room-1');
        return {
          hasInput: Boolean(input),
          hasConfirm: Boolean(confirmBtn),
          hasCancel: Boolean(cancelBtn),
          finalName: updatedGroup ? updatedGroup.name : ''
        };
      })()`,
      returnByValue: true,
    });

    const info = res.result.value;
    assert.equal(info.hasInput, true, '编辑态必须渲染行内 input');
    assert.equal(info.hasConfirm, true, '必须渲染对号确认按钮');
    assert.equal(info.hasCancel, true, '必须渲染叉号取消按钮');
    assert.equal(info.finalName, '全链路高可用研讨群', '确认后群聊名称必须更新');
  });

  await t.test('4. CDP 物理核心验收: 右键删除当前会话后，输入框保持可用并成功打字', async () => {
    // 4.1 触发 Session 1 的右键菜单并点击删除
    const deleteActionRes = await cdpCall('Runtime.evaluate', {
      expression: `(() => {
        const sessEl = document.querySelector('.session-item[data-id="sess-1"]');
        if (sessEl) {
          sessEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
        }
        const delBtn = document.querySelector('#session-context-menu button[data-action="delete"]');
        const hadDelBtn = Boolean(delBtn);
        if (delBtn) delBtn.click();

        return {
          hadDelBtn,
          remainingSessions: window.cdpApp.sessions.length,
          activeSessionId: window.cdpApp.activeSessionId
        };
      })()`,
      returnByValue: true,
    });

    const delInfo = deleteActionRes.result.value;
    assert.equal(delInfo.hadDelBtn, true, '右键菜单必须包含删除会话操作');
    assert.equal(delInfo.remainingSessions, 1, '删除后仅剩余 1 条会话');
    assert.equal(delInfo.activeSessionId, 'sess-2', '活动会话必须自动平滑切至下一条');

    // 4.2 物理度量与断言输入框可用性
    const inputStateRes = await cdpCall('Runtime.evaluate', {
      expression: `(() => {
        const input = document.getElementById('dock-prompt-input');
        if (!input) return { exists: false };
        const rect = input.getBoundingClientRect();
        return {
          exists: true,
          disabled: input.disabled,
          readOnly: input.readOnly,
          pointerEvents: getComputedStyle(input).pointerEvents,
          width: rect.width,
          height: rect.height
        };
      })()`,
      returnByValue: true,
    });

    const inputState = inputStateRes.result.value;
    assert.equal(inputState.exists, true, '输入框 DOM 必须存在');
    assert.equal(inputState.disabled, false, '删除会话后输入框绝对禁止被 disabled');
    assert.equal(inputState.readOnly, false, '删除会话后输入框绝对禁止被 readOnly');
    assert.equal(inputState.pointerEvents, 'auto', '输入框指针事件必须为 auto');
    assert.ok(inputState.height >= 44, '输入框触控热区必须 >= 44px');

    // 4.3 物理度量焦点自愈不变量：严禁手动调用 input.focus() 掩盖问题！
    // 输入框必须通过双阶 rAF 与选区恢复机制自动恢复焦点
    const activeElementRes = await cdpCall('Runtime.evaluate', {
      expression: `(() => {
        const active = document.activeElement;
        const input = document.getElementById('dock-prompt-input');
        return {
          activeId: active ? active.id : '',
          isInputActive: active === input,
          selectionStart: input ? input.selectionStart : -1,
          selectionEnd: input ? input.selectionEnd : -1,
          valueLen: input ? input.value.length : -1,
        };
      })()`,
      returnByValue: true,
    });

    const activeInfo = activeElementRes.result.value;
    assert.equal(activeInfo.isInputActive, true, '删除会话后输入框必须自动获得焦点，严禁依赖手动二次点击');
    assert.equal(activeInfo.activeId, 'dock-prompt-input', '当前活跃元素 ID 必须为 dock-prompt-input');
    assert.equal(activeInfo.selectionStart, activeInfo.valueLen, '光标选区起点必须处于文本末尾以绘制闪烁光标');
    assert.equal(activeInfo.selectionEnd, activeInfo.valueLen, '光标选区终点必须处于文本末尾以绘制闪烁光标');

    // 4.4 模拟真实键盘硬件物理键入 "Hello Hermes CDP"（直接向页面派发，无需二次点击）
    const textToType = 'Hello Hermes CDP';
    for (const char of textToType) {
      await cdpCall('Input.dispatchKeyEvent', {
        type: 'keyDown',
        text: char,
        unmodifiedText: char,
      });
      await cdpCall('Input.dispatchKeyEvent', {
        type: 'keyUp',
      });
    }

    // 4.5 读取输入框内部真实物理键入值
    const typedValueRes = await cdpCall('Runtime.evaluate', {
      expression: `document.getElementById('dock-prompt-input').value`,
      returnByValue: true,
    });

    assert.equal(
      typedValueRes.result.value,
      'Hello Hermes CDP',
      '删除会话后输入框必须能成功接收物理键盘键入！'
    );
  });



  await t.test('9. 动态时序闭环 4: 头像资产注入与全量会话回填验证 (防止时序冲刷丢失)', async () => {
    const avatarRes = await cdpCall('Runtime.evaluate', {
      expression: `(() => {
        // 模拟头像资产异步到达并持久注入
        const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const bot = window.cdpApp.profiles.find(p => p.name === 'arch-wang');
        if (bot) bot.avatar = dataUrl;
        window.cdpApp.sessions.forEach(s => {
          if (s.botName === 'arch-wang') s.botAvatar = dataUrl;
        });
        window.cdpApp.render();

        // Agent 行、群聊拼图行以及跨 Bot 会话行（继承所属 Bot 头像）都必须落成真实 <img>
        const botImg = document.querySelector('.rail-grouped-bot-row[data-profile="arch-wang"] img');
        const groupImg = document.querySelector('.rail-group-item img');
        const sessionImg = document.querySelector('.session-item[data-id="sess-2"] img');

        // 模拟会话对账刷新（二次渲染）
        window.cdpApp.render();
        const botImgAfter = document.querySelector('.rail-grouped-bot-row[data-profile="arch-wang"] img');
        const groupImgAfter = document.querySelector('.rail-group-item img');
        const sessionImgAfter = document.querySelector('.session-item[data-id="sess-2"] img');

        return {
          hasBotImg: Boolean(botImg),
          hasGroupImg: Boolean(groupImg),
          hasSessionImg: Boolean(sessionImg),
          hasBotImgAfter: Boolean(botImgAfter),
          hasGroupImgAfter: Boolean(groupImgAfter),
          hasSessionImgAfter: Boolean(sessionImgAfter),
        };
      })()`,
      returnByValue: true,
    });

    const avInfo = avatarRes.result.value;
    assert.equal(avInfo.hasBotImg, true, '智能体行必须渲染真实图片头像');
    assert.equal(avInfo.hasGroupImg, true, '群聊行必须渲染成员头像拼图');
    assert.equal(avInfo.hasSessionImg, true, '普通会话行必须继承所属 Bot 图片头像');
    assert.equal(avInfo.hasBotImgAfter, true, '重新渲染后智能体图片头像严禁被冲刷丢失');
    assert.equal(avInfo.hasGroupImgAfter, true, '重新渲染后群聊头像严禁被冲刷丢失');
    assert.equal(avInfo.hasSessionImgAfter, true, '重新渲染后普通会话继承头像严禁被冲刷丢失');
  });
});
