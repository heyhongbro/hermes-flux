import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CSS_REL = 'packages/desktop/src/renderer/styles.css';
const CSS = fs.readFileSync(path.join(ROOT, CSS_REL), 'utf8');
const MARK_START = '/* ═══ AUTO-GENERATED SKIN TABLE — 唯一真值源 packages/ui/src/tokens/skins.ts — 手改无效 ═══ */';
const MARK_END = '/* ═══ END AUTO-GENERATED SKIN TABLE ═══ */';

function loadSkinsTable() {
  const script = `import('file:///${path.join(ROOT, 'packages/ui/src/tokens/skins.ts').replace(/\\/g, '/')}').then(m => process.stdout.write(JSON.stringify({ slotIds: m.SLOT_IDS, skins: m.SKINS, palettes: m.BADGE_PALETTES })))`;
  return JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '-e', script], { encoding: 'utf8' }));
}
const T = loadSkinsTable();

test('前置：标记区两个 marker 均存在且顺序正确（缺失即报本因，不许静默退化）', () => {
  const s = CSS.indexOf(MARK_START);
  const e = CSS.indexOf(MARK_END);
  assert.ok(s >= 0, 'styles.css 缺少 AUTO-GENERATED SKIN TABLE 起始标记');
  assert.ok(e > s, '结束标记缺失或先于起始标记');
});

test('Flux publishes exactly two complete 44-slot themes', () => {
  assert.equal(T.slotIds.length, 44);
  assert.deepEqual(Object.keys(T.skins).sort(), ['jade-white', 'obsidian-gold']);
  assert.equal(T.skins['obsidian-gold'].variant, 'dark');
  assert.equal(T.skins['jade-white'].variant, 'light');
  assert.equal(Object.keys(T.palettes).length, 2);
  for (const def of Object.values(T.skins)) {
    assert.deepEqual(Object.keys(def.slots).sort(), T.slotIds.slice().sort());
    assert.deepEqual(Object.keys(def).sort(), ['label', 'slots', 'variant']);
  }
});

test('槽完备 + 调色板五语言齐全', () => {
  for (const [id, skin] of Object.entries(T.skins)) {
    for (const slot of T.slotIds) assert.ok(skin.slots[slot] && skin.slots[slot].length > 0, `${id} 缺槽 ${slot}`);
    const palId = skin.slots['badge-palette'];
    if (palId !== 'none') assert.equal(Object.keys(T.palettes[palId]).length, 5, `${palId} 五语言不齐`);
  }
});

test('再生成幂等：check 模式零差异', () => {
  execFileSync(process.execPath, ['--experimental-strip-types', path.join(ROOT, 'scripts/design-audit/emit-skins.mjs'), 'check'], { stdio: 'pipe' });
});

test('标记区外全文件禁止出现任何皮肤槽名（SLOT_IDS ∪ LEGACY 旧名）的 --x: 定义行——不依赖判型器的独立判据', () => {
  const outside = CSS.slice(0, CSS.indexOf(MARK_START)) + CSS.slice(CSS.indexOf(MARK_END) + MARK_END.length);
  const forbidden = new Set([...T.slotIds, ...Object.keys(T.palettes['palette-1']).flatMap(lang => ['bg','text','border'].map(part => '--badge-' + lang + '-' + part))]);
  const hits = [...outside.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]).filter((n) => forbidden.has(n));
  assert.deepEqual(hits, [], `标记区外存在皮肤槽级定义（无论藏在何种选择器内均非法）: ${[...new Set(hits)].join(',')}`);
});

test('皮肤槽位契约与数据完整性校验：所有槽位具有合法格式，且单一真值源自洽', () => {
  const genSection = CSS.slice(CSS.indexOf(MARK_START), CSS.indexOf(MARK_END));
  for (const [skinId, def] of Object.entries(T.skins)) {
    assert.ok(def.label, `${skinId} 必须具有 label`);
    assert.ok(def.variant === 'dark' || def.variant === 'light', `${skinId} variant 必须为 dark 或 light`);
    for (const slot of T.slotIds) {
      if (slot === 'badge-palette') {
        assert.ok(typeof def.slots[slot] === 'string', `${skinId}.${slot} 必须为字符串`);
        continue;
      }
      const value = def.slots[slot];
      assert.ok(value && typeof value === 'string', `${skinId}.${slot} 槽位缺失有效值`);
      // 断言生成块中确实输出了该槽位
      assert.ok(genSection.includes(`${slot}:`), `${skinId} 生成块缺少槽位 ${slot}`);
    }
  }
});

test('改名锚点：幽灵旧名在组件文件清零，新槽名计数稳定（波③舱重写时随删）', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const dock = read('packages/ui/src/components-react/input-dock/InputDock.tsx');
  const mid = [
    'packages/ui/src/components-react/middle-pod/MiddlePod.tsx',
    'packages/ui/src/components-react/middle-pod/ConversationCanvas.tsx',
    'packages/ui/src/components-react/middle-pod/ContextGauge.tsx',
    'packages/ui/src/components-react/middle-pod/SideAgentCapsule.tsx',
  ].map(read).join('\n');
  // 左舵迁 React 后模板文件已删除，锚点改到新组件与其视图模型
  const railReact = read('packages/ui/src/components-react/GroupedLeftRail.tsx');
  const railModel = read('packages/ui/src/components-react/leftRailModel.ts');
  for (const [name, src] of [['--bg-hover', dock], ['--bg-surface-1', dock], ['--bg-surface-1', mid], ['--bg-main', railReact], ['--bg-main', railModel]]) {
    assert.equal((src.match(new RegExp('var\\(' + name, 'g')) ?? []).length, 0, `幽灵旧名 ${name} 复活`);
  }
  // 【舱重写】输入舱的配色已整体归口 conversation.css 的语义类：模板不再消费任何
  // 颜色 Token，只输出语义类名。这里守住"归零"这个事实，防止又有人往模板里塞内联色。
  assert.equal((dock.match(/var\(--card-hover\)/g) ?? []).length, 0, '输入舱模板不得再消费 --card-hover');
  assert.equal((dock.match(/var\(--popover\)/g) ?? []).length, 0, '输入舱模板不得再消费 --popover');
  // 工具胶囊模板链路已整体删除（流式补丁通道改用 ToolBlocks 组件静态渲染），
  // 因此 MiddlePod 不再有任何 --popover 消费点。
  assert.equal((mid.match(/var\(--popover\)/g) ?? []).length, 0, 'MiddlePod 工具模板删除后不得再残留 --popover 消费');
  // 旧模板曾直接内联消费 var(--background) 作为行底色；React 版改用语义 Token（bg-sidebar / bg-panel）
  assert.equal((railReact.match(/var\(--background\)/g) ?? []).length, 0, 'React 左轨不得直接消费 --background');
  assert.ok((railReact.match(/bg-sidebar|bg-panel|bg-card/g) ?? []).length > 0, 'React 左轨必须走语义背景 Token');
});

test('组件 var() 全部可解析：引用面 ⊆ 定义面（剥块注释/行尾注释；防新增悬空引用）', () => {
  const walk = (dir, out = []) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out); else if (/\.(ts|css)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
  const defined = new Set();
  const referenced = new Map();
  for (const f of [...walk(path.join(ROOT, 'packages/ui/src')), ...walk(path.join(ROOT, 'packages/desktop/src'))]) {
    const src = stripComments(fs.readFileSync(f, 'utf8'));
    for (const m of src.matchAll(/(--[a-z0-9-]+)\s*:/gi)) defined.add(m[1]);
    for (const m of src.matchAll(/setProperty\(\s*['"](--[a-z0-9-]+)['"]/g)) defined.add(m[1]);
    for (const m of src.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/gi)) referenced.set(m[1], (referenced.get(m[1]) ?? false) || !m[2]);
  }
  const ghosts = [...referenced.entries()].filter(([name, noFallbackSeen]) => noFallbackSeen && !defined.has(name));
  assert.deepEqual(ghosts, [], `存在无定义的幽灵引用: ${ghosts.map((g) => g[0]).join(',')}`);
});

test('Flux 画布与渐变遮罩统一使用 --stage-canvas', () => {
  assert.match(CSS, /--stage-canvas:\s*var\(--panel\)/);
  assert.match(CSS, /\[data-variant="light"\] .flux-main-block\s*\{\s*--stage-canvas:\s*var\(--card\)/);
  const convCss = fs.readFileSync(path.join(ROOT, 'packages/ui/src/styles/conversation.css'), 'utf8');
  assert.match(
    convCss,
    /\.conv-top-scrim\s*\{[^}]*var\(--stage-canvas,\s*var\(--panel\)\)/,
    '.conv-top-scrim 必须绑定 --stage-canvas（回退 --panel）',
  );
  assert.match(
    convCss,
    /\.conv-dock-scrim\s*\{[^}]*var\(--stage-canvas,\s*var\(--panel\)\)/,
    '.conv-dock-scrim 必须绑定 --stage-canvas（回退 --panel）',
  );
});
