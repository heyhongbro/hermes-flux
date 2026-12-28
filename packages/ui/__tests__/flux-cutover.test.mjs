import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SKINS, SKIN_IDS, resolveSkinId, getToggleTheme } from '../dist/tokens/skins.js';
import { fluxMetrics, fluxSurface } from '../dist/tokens/flux.js';
import { DICTIONARIES, zhDict, enDict, t, setLocale, getLocale } from '../dist/i18n/index.js';

const root = path.resolve(import.meta.dirname, '../../..');
const retired = new Set('--bg-window --bg-card --bg-card-hover --bg-card-active --bg-elevated --bg-rail --bg-panel --bg-input --bg-code --bg-backdrop --text-main --text-secondary --text-muted --text-faint --accent --accent-hover --accent-dim --accent-glow --accent-subtle --accent-border --accent-text --jade-pulse --jade-glow --danger-color --border-medium'.split(' '));

test('only two Flux themes can be written, including after upgrading old preferences', () => {
  assert.deepEqual(SKIN_IDS.slice().sort(), ['jade-white', 'obsidian-gold']);
  for (const saved of [null, undefined, '', 'invalid', 'constructor', '__proto__', 'ayu-dark', 'obsidian-gold', 'jade-white', 'suet-jade', 'warm-paper', 'ayu-light']) {
    const light = ['jade-white', 'suet-jade', 'warm-paper', 'ayu-light'].includes(saved);
    assert.equal(resolveSkinId(saved), light ? 'jade-white' : 'obsidian-gold');
    assert.equal(getToggleTheme(saved), light ? 'obsidian-gold' : 'jade-white');
  }
});

test('first paint CSS and both running shells agree for every Flux role', () => {
  const css = fs.readFileSync(path.join(root, 'packages/desktop/src/renderer/styles.css'), 'utf8');
  for (const id of ['obsidian-gold', 'jade-white']) {
    const block = css.match(new RegExp('\\[data-theme="' + id + '"\\]\\s*\\{([^}]+)\\}'));
    assert.ok(block, id);
    const vars = Object.fromEntries([...block[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]]));
    for (const density of ['desktop', 'mobile']) {
      const roles = fluxSurface(id, density);
      for (const [key, value] of Object.entries(SKINS[id].slots)) {
        if (key === 'badge-palette') continue;
        assert.equal(vars[key], value, id + ' css ' + key);
        assert.equal(roles[key], value, id + ' ' + density + ' ' + key);
      }
    }
  }
  const rootBlock = css.match(/:root\s*\{([^}]+)\}/);
  assert.ok(rootBlock, ':root block missing in styles.css');
  const rootVars = Object.fromEntries([...rootBlock[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]]));
  const desktopMetrics = fluxMetrics('desktop');
  assert.equal(rootVars['--duration-fast'], desktopMetrics['--duration-fast'], '--duration-fast must match flux.ts');
  assert.equal(rootVars['--duration-normal'], desktopMetrics['--duration-normal'], '--duration-normal must match flux.ts');
});

test('no retired CSS roles or skin selectors in any product shell', () => {
  const hits = [];
  for (const pkg of ['desktop', 'mobile', 'ui']) {
    const src = path.join(root, 'packages', pkg, 'src');
    for (const file of fs.readdirSync(src, { recursive: true })) {
      if (!/\.(tsx?|css|html|jsx?)$/.test(file)) continue;
      const code = fs.readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const found = (code.match(/--[\w-]+/g) ?? []).find(v => retired.has(v));
      if (found || /data-theme\s*=\s*["']?(ayu-|suet-jade|warm-paper)/.test(code)) hits.push([pkg, file, found]);
    }
  }
  assert.deepEqual(hits, []);
});

test('all 17 locales have identical non-empty keys and named placeholders without unintended Han leakage', () => {
  const localeIds = Object.keys(DICTIONARIES);
  assert.equal(localeIds.length, 17);
  const zhKeys = Object.keys(zhDict).sort();
  assert.deepEqual(zhKeys, Object.keys(enDict).sort());
  const params = text => (text.match(/\{[\w.-]+\}/g) ?? []).sort();
  const hanAllowedLocales = new Set(['zh-CN', 'zh-TW', 'ja-JP']);
  const endonymKeys = new Set(['settings.languageZh', 'mobile.settings.langZh']);
  for (const [localeId, dict] of Object.entries(DICTIONARIES)) {
    assert.deepEqual(Object.keys(dict).sort(), zhKeys, `${localeId} key mismatch`);
    for (const [key, zh] of Object.entries(zhDict)) {
      const value = dict[key];
      assert.ok(zh.trim() && value.trim(), `${localeId}:${key} empty`);
      assert.deepEqual(params(zh), params(value), `${localeId}:${key} placeholder mismatch`);
      if (!hanAllowedLocales.has(localeId) && !endonymKeys.has(key)) {
        assert.doesNotMatch(value, /\p{Script=Han}/u, `${localeId}:${key} contains Han`);
      }
    }
  }
});

test('setLocale updates document lang and RTL direction for Arabic and restores LTR for other locales', () => {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevLocale = getLocale();
  const html = { lang: '', dir: '' };
  try {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { documentElement: html },
    });
    setLocale('ar');
    assert.equal(getLocale(), 'ar-SA');
    assert.equal(html.lang, 'ar-SA');
    assert.equal(html.dir, 'rtl');
    setLocale('ar-SA');
    assert.equal(html.dir, 'rtl');
    setLocale('ja');
    assert.equal(getLocale(), 'ja-JP');
    assert.equal(html.lang, 'ja-JP');
    assert.equal(html.dir, 'ltr');
    setLocale('en-US');
    assert.equal(html.lang, 'en-US');
    assert.equal(html.dir, 'ltr');
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else delete globalThis.document;
    setLocale(prevLocale);
  }
});

test('gatewayFeedback localizes bridge responses across newly added locales with parameters preserved', async () => {
  const { gatewayFeedback } = await import('../dist/i18n/gatewayFeedback.js');
  const saved = getLocale();
  try {
    for (const loc of ['zh-TW', 'ja-JP', 'fr-FR', 'ar-SA']) {
      setLocale(loc);
      const statusMsg = gatewayFeedback('服务返回异常 HTTP 403');
      assert.ok(statusMsg.includes('403'), `${loc}: ${statusMsg}`);
      assert.notEqual(statusMsg, '服务返回异常 HTTP 403', `${loc} should translate HTTP status feedback`);
      const latencyMsg = gatewayFeedback('网关直连就绪 (无需认证) · 延迟 123ms');
      assert.ok(latencyMsg.includes('123'), `${loc}: ${latencyMsg}`);
    }
  } finally {
    setLocale(saved);
  }
});

test('changing the locale preserves user-provided names literally', () => {
  const old = getLocale();
  try {
    for (const [locale, prefix] of [['zh-CN', '已选'], ['en-US', 'Selected']]) {
      setLocale(locale);
      const text = t('settings.customEndpointApplyToCount', { selected: '$&{total}', total: 5 });
      assert.ok(text.includes('$&{total}/5'), text);
      assert.ok(text.toLowerCase().includes(prefix.toLowerCase()), text);
    }
  } finally { setLocale(old); }
});

test('connection feedback follows the active locale, including an already open login form', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { GatewayOnboardingDirectForm } = await import('../dist/components-react/onboarding/GatewayOnboardingDirectForm.js');
  const old = getLocale();
  const cases = [
  [
    "Relay 隧道连接失败",
    "Could not connect to the relay tunnel"
  ],
  [
    "服务返回异常 HTTP 403",
    "Gateway returned HTTP 403"
  ],
  [
    "网关直连就绪 (无需认证) · 延迟 123ms",
    "Direct connection ready (no sign-in required) · 123 ms"
  ],
  [
    "该网关开启了安全拦截，必须输入用户名与密码",
    "This gateway requires a username and password"
  ],
  [
    "认证失败: 用户名或密码错误 (HTTP 403)",
    "Incorrect username or password (HTTP 403)"
  ],
  [
    "登录接口异常 HTTP 403",
    "Sign-in failed (HTTP 403)"
  ],
  [
    "获取 WebSocket 凭证失败 HTTP 403",
    "Could not get a WebSocket ticket (HTTP 403)"
  ],
  [
    "认证接口未下发 WebSocket 凭证 (ticket 为空)",
    "The gateway returned an empty WebSocket ticket"
  ],
  [
    "认证成功 · 延迟 123ms · Gateway v1.2.3",
    "Signed in · 123 ms · Gateway v1.2.3"
  ],
  [
    "网络连接失败: ERR_NET",
    "Connection failed. ERR_NET"
  ],
  [
    "无法访问目标网关",
    "Gateway unreachable"
  ],
  [
    "网络连接失败: 无法访问目标网关",
    "Connection failed. Gateway unreachable"
  ],
  [
    "请先填写网关地址",
    "Please enter the gateway URL first"
  ],
  [
    "custom error 17",
    "custom error 17"
  ]
];
  try {
    for (const [message, translated] of cases) {
      const snapshot = { gateway: { url: '', test: { ok: false, message } } };
      const render = () => renderToStaticMarkup(createElement(GatewayOnboardingDirectForm, { snapshot, actions: {} }));
      setLocale('zh-CN');
      assert.ok(render().includes(message), message);
      setLocale('en-US');
      assert.ok(render().includes(translated), translated);
    }
  } finally { setLocale(old); }
});

test('retired templates cannot ship beside their React replacements', () => {
  const files = ["Group/GroupRoomView","Group/GroupPromotionDialog","Bot/BotProfileCard","MiddlePod/BtwCapsule","MiddlePod/WorkerDelegationCard","InspectionPod/SubagentTerminalView","TaskModal/NewTaskModal","Project/ProjectTreeViewer","StatusBar/StatusBar","Modal/ConfirmModal","ContextMenu/ContextMenu","InspectionPod/InspectionPod","MiddlePod/MiddlePod"];
  const entry = fs.readFileSync(path.join(root, 'packages/ui/src/index.ts'), 'utf8');
  for (const file of files) {
    assert.ok(!entry.includes('components/' + file + '.js'), file);
    assert.ok(!fs.existsSync(path.join(root, 'packages/ui/src/components', file + '.ts')), file);
  }
  const retiredSettings = ['BotHeroCarousel.tsx', 'CloudSettingsPanel.tsx', 'CloudInstanceRoutesEditor.tsx', 'McpOAuthInlinePanel.tsx'];
  const settingsEntry = fs.readFileSync(path.join(root, 'packages/ui/src/components-react/settings/index.ts'), 'utf8');
  for (const file of retiredSettings) {
    assert.equal(fs.existsSync(path.join(root, 'packages/ui/src/components-react/settings', file)), false, file);
    assert.ok(!settingsEntry.includes(file.replace(/\.tsx$/, '.js')), file);
  }
  const mobileCss = fs.readFileSync(path.join(root, 'packages/ui/src/styles/mobile-shell.css'), 'utf8');
  for (const cls of ['m-settings-card', 'm-settings-kv-row', 'm-settings-field', 'm-settings-seg-btn', 'm-settings-seg-row', 'm-settings-status-pill', 'm-settings-test-msg']) {
    assert.equal(mobileCss.includes('.' + cls), false, `retired CSS selector .${cls} must be removed from mobile-shell.css`);
  }
  assert.equal(fs.existsSync(path.join(root, 'packages/desktop/src/renderer/events/onboardingController.ts')), false);
});

test('static islands use the shared input and confirmation button contracts', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ConfirmModal } = await import('../dist/components-react/ConfirmModal.js');
  for (const isDanger of [true, false]) {
    const html = renderToStaticMarkup(createElement(ConfirmModal, { density: 'mobile', isOpen: true, title: '', message: '', isDanger, inputLabel: 'A < B', inputDefaultValue: '"><script>' }));
    assert.equal((html.match(/<button[^>]*text-action/g) ?? []).length, 2);
    assert.equal((html.match(/<button[^>]*min-h-11/g) ?? []).length, 1);
    assert.equal((html.match(/<button[^>]*min-h-8[^>]*after:-inset-y-2/g) ?? []).length, 2);
    assert.match(html, /<input[^>]*min-h-11/);
    assert.match(html, /aria-label="A &lt; B"/);
    assert.doesNotMatch(html, /<script>/);
    assert.ok(html.includes(isDanger ? 'btn-tint-destructive' : 'btn-tint-primary'));
  }
  const desktopConfirm = renderToStaticMarkup(createElement(ConfirmModal, { density: 'desktop', isOpen: true, title: 'Rename', message: 'Enter name', inputDefaultValue: 'demo' }));
  const desktopInputTag = desktopConfirm.match(/<input[^>]*id="flux-confirm-modal-input"[^>]*>/)?.[0] ?? '';
  assert.match(desktopInputTag, /\bh-9\b/);
  assert.doesNotMatch(desktopInputTag, /\bmin-h-11\b/);
  const remainingComponents = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith('.ts')) {
        remainingComponents.push(path.relative(path.join(root, 'packages/ui/src/components'), full).split(path.sep).join('/'));
      }
    }
  };
  walk(path.join(root, 'packages/ui/src/components'));
  assert.deepEqual(remainingComponents, ['LeftRail/types.ts'], 'packages/ui/src/components 只能保留纯类型文件 LeftRail/types.ts');
});

test('the same code block refreshes its accessible copy label on locale-only changes', async () => {
  await warmHighlight();
  const {renderMarkdownCore: renderMarkdown} = await import('../dist/lib/markdown.js');
  const saved = getLocale();
  try {
    for (const locale of ['zh-CN','en-US','zh-CN']) {
      setLocale(locale);
      for (const opts of [{}, { workspaceRoot: '/src' }]) {
        const html = renderMarkdown('```js\nconst flag = true;\n```', opts);
        assert.ok(html.includes('aria-label="' + t('common.copy') + '"'), locale);
      }
    }
  } finally { setLocale(saved); }
});

async function warmHighlight() {
  const highlighter = await import('../dist/lib/highlight.js');
  const original = globalThis.requestIdleCallback;
  try {
    globalThis.requestIdleCallback = run => run();
    highlighter.warmUpHighlighting();
  } finally {
    if (original) globalThis.requestIdleCallback = original;
    else delete globalThis.requestIdleCallback;
  }
  assert.ok(highlighter.isHighlightReady());
}

test('syntax highlighting resolves colors from Flux roles after warm-up', async () => {
  await warmHighlight();
  const { highlightCode } = await import('../dist/lib/highlight.js');
  const code = highlightCode('const x = "demo"; // note', 'js');
  assert.match(code, /var\(--hl-keyword\)/);
  assert.match(code, /var\(--hl-string\)/);
  assert.match(code, /var\(--hl-comment\)/);
});

test('mobile cloud login, bind and skip controls meet touch density', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { OnboardingGatewayLoginStep } = await import('../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js');
  const snapshot = { gateways: [{ id: 'relay_1', name: 'Studio', status: 'auth_error', enabled: true }] };
  const html = renderToStaticMarkup(createElement(OnboardingGatewayLoginStep, { snapshot, actions: {}, isMobile: true }));
  for (const id of ['user-input', 'pass-input', 'bind-new-btn', 'submit-btn', 'skip-auth-btn']) {
    const tag = html.match(new RegExp('<[^>]+data-testid="onboard-gw-' + id + '"[^>]*>'));
    assert.ok(tag, id);
    if (id === 'bind-new-btn') {
      assert.match(tag[0], /min-h-8/);
      assert.match(tag[0], /after:-inset-y-2/);
    } else assert.match(tag[0], /min-h-11/, id);
  }
});
