import test from 'node:test';
import assert from 'node:assert/strict';

import { RULES } from '../gates/rules.mjs';
import { parseUnifiedDiffAddedLines } from '../gates/lib/changed.mjs';
import { stripComments } from '../gates/lib/scanner.mjs';

function makeCtx(src, addedLines = null) {
  return { ...stripComments(src), warnings: [], addedLines };
}

function runRule(id, src, file, addedLines = null) {
  const rule = RULES.find((r) => r.id === id || (id.startsWith('arch/') && r.id === 'arch'));
  assert.ok(rule, `规则 ${id} 未注册`);
  const all = rule.check(file, makeCtx(src, addedLines));
  return id.startsWith('arch/') ? all.filter((v) => v.ruleId === id) : all;
}

const TSX_AUTOMATION = 'packages/ui/src/components-react/automation/Sample.tsx';
const TSX_MOBILE = 'packages/ui/src/components-react/mobile/Sample.tsx';
const CSS_MOBILE = 'packages/ui/src/styles/mobile-shell.css';

test('visual/no-raw-switch：拦截 JSX 手写 switch 与 CSS 开关，放行 :not([role="switch"]) 与 primitives/Switch.tsx', () => {
  assert.equal(
    runRule('visual/no-raw-switch', `<button role="switch" aria-checked={true} />`, TSX_AUTOMATION).length,
    1,
  );
  assert.equal(
    runRule('visual/no-raw-switch', `<button role={'switch'} aria-checked={true} />`, TSX_AUTOMATION).length,
    1,
  );
  assert.equal(
    runRule('visual/no-raw-switch', `.m-toggle-switch { width: 36px; }`, CSS_MOBILE).length,
    1,
  );
  // 合法放行：Switch 原语自身 与 :not([role="switch"]) 选择器
  assert.equal(
    runRule('visual/no-raw-switch', `<Switch checked />`, 'packages/ui/src/components-react/primitives/Switch.tsx').length,
    0,
  );
  assert.equal(
    runRule('visual/no-raw-switch', `.m-panel button:not([role="switch"]) { min-height: 32px; }`, CSS_MOBILE).length,
    0,
  );
});

test('visual/no-raw-select：拦截业务组件原生 <select>，放行 primitives/Select.tsx', () => {
  assert.equal(runRule('visual/no-raw-select', `<select value={v}><option>a</option></select>`, TSX_MOBILE).length, 1);
  assert.equal(
    runRule('visual/no-raw-select', `<select />`, 'packages/ui/src/components-react/primitives/Select.tsx').length,
    0,
  );
});

test('visual/no-primitive-css-override：拦截对原语内部类名与 data-atom 的 CSS 覆写', () => {
  assert.equal(runRule('visual/no-primitive-css-override', `.hf-gw-pane .hf-apple-switch { background: red; }`, CSS_MOBILE).length, 1);
  assert.equal(runRule('visual/no-primitive-css-override', `[data-atom="switch"] { opacity: 0.5; }`, CSS_MOBILE).length, 1);
  assert.equal(runRule('visual/no-primitive-css-override', `.m-shell .m-settings-scope-select { height: 32px; }`, CSS_MOBILE).length, 1);
  assert.equal(runRule('visual/no-primitive-css-override', `.m-sheet-backdrop { opacity: 1; }`, CSS_MOBILE).length, 1);
  assert.equal(runRule('visual/no-primitive-css-override', `.m-page-sheet-backdrop { opacity: 1; }`, CSS_MOBILE).length, 1);
  assert.equal(runRule('visual/no-primitive-css-override', `button:not([role="switch"]) { cursor: pointer; }`, CSS_MOBILE).length, 0);
});

test('visual/no-primitive-color-override：拦截颜色覆写与内联颜色 style，不误伤字号/对齐/回调子元素', () => {
  assert.equal(
    runRule('visual/no-primitive-color-override', `<Select className="bg-secondary/50 border-border-subtle" />`, TSX_AUTOMATION).length,
    2,
  );
  assert.equal(
    runRule('visual/no-primitive-color-override', `<Button className={cn('!bg-destructive', active && 'data-[state=open]:text-primary')} />`, TSX_AUTOMATION, new Set([1])).length,
    2,
  );
  assert.equal(
    runRule('visual/no-primitive-color-override', `<Switch style={{ backgroundColor: 'red' }} />`, TSX_AUTOMATION).length,
    1,
  );
  // 合法放行：字号/对齐/非颜色边框/renderValue 回调内子元素
  assert.equal(
    runRule(
      'visual/no-primitive-color-override',
      `<Select variant="ghost" className="w-auto text-body border-0" renderValue={() => <span className="text-foreground">ok</span>} />`,
      TSX_AUTOMATION,
    ).length,
    0,
  );
});

test('visual/no-raw-input：全局拦截文本/搜索 <input>，豁免含换行箭头的 file/checkbox/radio/hidden', () => {
  const src = [
    '<input type="text" value={a} />',
    '<input',
    '  onChange={(e) => handle(e)}',
    '  type="file"',
    '/>',
    '<input type="checkbox" className="sr-only" />',
    '<input type="search" value={b} />',
  ].join('\n');

  const hits = runRule('visual/no-raw-input', src, TSX_MOBILE);
  assert.deepEqual(hits.map((h) => h.line), [1, 7]);
});

test('arch/no-cross-feature-settings-import：泛化拦截除 settings/gallery/mobile 外全部业务域引用 settings/，允许 mobile 桥接但禁已迁移控件', () => {
  assert.equal(
    runRule('arch/no-cross-feature-settings-import', `import { SegmentedControl } from '../settings/SegmentedControl.js';`, TSX_AUTOMATION).length,
    1,
  );
  assert.equal(
    runRule('arch/no-cross-feature-settings-import', `import { Foo } from '../settings/Foo.js';`, 'packages/ui/src/components-react/onboarding/Sample.tsx').length,
    1,
  );
  assert.equal(
    runRule('arch/no-cross-feature-settings-import', `import { Foo } from '../settings/Foo.js';`, 'packages/ui/src/components-react/interactive/Sample.tsx').length,
    1,
  );
  assert.equal(
    runRule('arch/no-cross-feature-settings-import', `import { Foo } from '../settings/Foo.js';`, 'packages/ui/src/components-react/gallery/Gallery.tsx').length,
    0,
  );
  assert.equal(
    runRule('arch/no-cross-feature-settings-import', `import { Foo } from './Foo.js';`, 'packages/ui/src/components-react/settings/Bar.tsx').length,
    0,
  );
  assert.equal(
    runRule('arch/no-cross-feature-settings-import', `import { SettingsGatewayScopeBar } from '../settings/SettingsGatewayScopeBar.js';`, TSX_MOBILE).length,
    1,
  );
  assert.equal(
    runRule('arch/no-cross-feature-settings-import', `import { GatewaySettingsPanel } from '../settings/GatewaySettingsPanel.js';`, TSX_MOBILE).length,
    0,
  );
});

test('CSS 样式表扫描：theme 与 typo-font-size 声明 cssAware 并拦死色值与字面量字号（自动生成皮肤表豁免）', () => {
  const themeRule = RULES.find((r) => r.id === 'theme');
  const typoRule = RULES.find((r) => r.id === 'typo-font-size');
  assert.equal(themeRule?.cssAware, true);
  assert.equal(typoRule?.cssAware, true);

  assert.equal(runRule('theme', `.x { color: #38BDF8; }`, 'packages/ui/src/styles/workspace.css').length, 1);
  assert.equal(
    runRule(
      'theme',
      '/* ═══ AUTO-GENERATED SKIN TABLE ═══ */\n[data-theme="obsidian-gold"] { --info: #adb4ff; }\n/* ═══ END AUTO-GENERATED SKIN TABLE ═══ */\n.x { color: var(--info); }',
      'packages/desktop/src/renderer/styles.css',
    ).length,
    0,
  );
  assert.equal(runRule('typo-font-size', `.x { font-size: 13px; }`, 'packages/ui/src/styles/workspace.css').length, 1);
  assert.equal(runRule('typo-font-size', `.x { font-size: var(--fs-body); }`, 'packages/ui/src/styles/workspace.css').length, 0);
});

test('parseUnifiedDiffAddedLines：准确解析 git diff -U0 新增行号', () => {
  const diff = [
    'diff --git a/packages/ui/src/a.tsx b/packages/ui/src/a.tsx',
    'index 111..222 100644',
    '--- a/packages/ui/src/a.tsx',
    '+++ b/packages/ui/src/a.tsx',
    '@@ -10,0 +11,2 @@',
    '+const x = 1;',
    '+const y = 2;',
    '@@ -25,1 +27,1 @@',
    '-old',
    '+new',
  ].join('\n');

  const map = parseUnifiedDiffAddedLines(diff);
  assert.deepEqual([...map.get('packages/ui/src/a.tsx')], [11, 12, 27]);
});
