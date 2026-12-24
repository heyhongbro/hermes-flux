import test from 'node:test';
import assert from 'node:assert/strict';

import { applyFontPreferences, DEFAULT_FONT_PREFERENCES } from '../dist/tokens/fontPreferences.js';
import { fluxMetrics } from '../dist/tokens/flux.js';

/**
 * 假 root：只记录 applyFontPreferences 写入的 CSS 变量。
 * 【为什么需要】--ui-text-caption 只在运行时注入，SSR 断言只能看到组件里的变量名，
 *   删掉 fontPreferences 的写入整行测试也不会红；这里直接验证副作用。
 */
function fakeRoot() {
  const props = new Map();
  return {
    props,
    style: {
      setProperty(key, value) {
        props.set(key, value);
      },
    },
  };
}

const cases = [
  ['small', '10px'],
  ['medium', '11px'],
  ['large', '12px'],
];

for (const [sizeScale, expected] of cases) {
  test(`applyFontPreferences：${sizeScale} 档把 --ui-text-caption 收敛为 ${expected}`, () => {
    const root = fakeRoot();
    applyFontPreferences({ ...DEFAULT_FONT_PREFERENCES, sizeScale }, root);
    assert.equal(
      root.props.get('--ui-text-caption'),
      expected,
      'Agent 选择卡的字号必须跟随用户档位，且落在整数 px、不得跌破 10px',
    );
  });
}

test('fluxMetrics mobile scales --fs-* tokens monotonically while keeping --flux-hit at 44px', () => {
  const sm = fluxMetrics('mobile', 'small');
  const md = fluxMetrics('mobile', 'medium');
  const lg = fluxMetrics('mobile', 'large');
  for (const key of ['--fs-body', '--fs-aux', '--fs-section', '--fs-title', '--fs-dialog', '--fs-action', '--fs-description']) {
    const s = Number.parseFloat(sm[key]);
    const m = Number.parseFloat(md[key]);
    const l = Number.parseFloat(lg[key]);
    assert.ok(s < m && m < l, `expected ${key} small(${s}) < medium(${m}) < large(${l})`);
  }
  assert.equal(sm['--flux-hit'], '44px');
  assert.equal(md['--flux-hit'], '44px');
  assert.equal(lg['--flux-hit'], '44px');
  assert.equal(sm['--fs-body'], '13px');
  assert.equal(md['--fs-body'], '15px');
  assert.equal(lg['--fs-body'], '18px');
  assert.equal(md['--fs-action'], '14px');
  assert.equal(md['--fs-dialog'], '16px');
  assert.equal(md['--fs-description'], '13px');
  assert.equal(sm['--fs-aux'], '10px');
  assert.equal(md['--fs-aux'], '12px');
  assert.equal(lg['--fs-aux'], '14px');
  assert.equal(sm['--fs-section'], '13px');
  assert.equal(md['--fs-section'], '15px');
  assert.equal(lg['--fs-section'], '18px');
  assert.equal(sm['--chat-text-markdown'], '12px');
  assert.equal(md['--chat-text-markdown'], '14px');
  assert.equal(lg['--chat-text-markdown'], '17px');
});
