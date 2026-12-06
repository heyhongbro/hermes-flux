/**
 * 左轨折叠态几何断言助手（跨包测试共用）。
 *
 * 设计意图 (Why)：
 *   单栏分组左侧栏（GroupedLeftRail）折叠态必须彻底收拢至 0px（width / flex / min-width / max-width），
 *   不渲染抽屉上下文与任何双轨微轨残留，保证折叠后舞台最大化且零像素偏差。
 */
import assert from 'node:assert/strict';

/** 从单个标签字符串的 style 属性里读取指定 CSS 属性值。 */
function readStyleProp(tag, prop) {
  const style = tag.match(/style="([^"]*)"/)?.[1] ?? '';
  const decl = style
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${prop}:`));
  return decl ? decl.slice(prop.length + 1).trim() : undefined;
}

/**
 * 断言折叠态左轨几何：收拢为 0px，且无微轨与抽屉残留。
 *
 * @param {string} markup 左轨渲染产物
 */
export function assertCollapsedRailGeometry(markup) {
  const aside = markup.match(/<aside[^>]*data-testid="react-left-rail"[^>]*>/)?.[0];
  assert.ok(aside, '折叠态必须渲染外层轨 <aside data-testid="react-left-rail">');
  assert.equal(markup.includes('id="flux-station-rail"'), false, '折叠态不得渲染已废弃的双轨微轨');
  assert.equal(markup.includes('flux-context-drawer'), false, '折叠态不得渲染抽屉容器');

  const outerWidth = readStyleProp(aside, 'width');
  assert.equal(outerWidth, '0px', '折叠态外层轨宽必须严格收敛为 0px');

  const flex = readStyleProp(aside, 'flex');
  assert.equal(flex?.replace(/^0 0 /, ''), outerWidth, '折叠态 flex-basis 必须与 width 完全一致');
  assert.equal(readStyleProp(aside, 'min-width'), outerWidth, '折叠态 min-width 必须与 width 完全一致');
  assert.equal(readStyleProp(aside, 'max-width'), outerWidth, '折叠态 max-width 必须与 width 完全一致');
}
