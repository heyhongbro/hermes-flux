/**
 * 默认 Bot 头像兜底守卫（渐变底 + 首字母）。
 *
 * 设计意图 (Why)：
 *   无 avatarUrl 时的兜底图案是全局共享原语（微轨 / 会话行 / 任务弹窗 / 在场指示器都用它），
 *   必须把新结构钉死，避免以后又漂回「几何图腾 + 黑瞳孔」，也避免有人把颜色写死。
 *
 * 防范的历史坑 (Pitfall)：
 *   旧兜底用「形状 × 色调」哈希画出多种几何形状，实际多半落到同一个 rect 分支，
 *   外加两颗写死 #18181B 的瞳孔，暗色主题下脏、且多个 Bot 难以区分。
 *
 * 约束与规则 (Rules)：
 *   1. 断言基于真实渲染字符串，禁止只断言"函数被调用过"；
 *   2. 颜色只允许语义 token（--primary/--success/--warning + --primary-foreground），
 *      出现任何十六进制色值都必须失败；
 *   3. 渐变 id 由名字哈希派生，同名稳定、异名互不共享。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBotAvatar } from '../dist/utils/botAvatar.js';

const gradientIdOf = (html) => /<linearGradient id="([^"]+)"/.exec(html)?.[1];

test('默认兜底：135° 线性渐变底 + 首字母，不再有几何图腾与黑瞳孔', () => {
  const html = renderBotAvatar('bot-alpha', 'Alpha', undefined, 36);

  assert.match(html, /<svg[^>]*viewBox="0 0 36 36"/, '兜底必须是 36×36 视口的 SVG');

  const gradient = /<linearGradient id="([^"]+)" x1="0" y1="0" x2="1" y2="1">([\s\S]*?)<\/linearGradient>/.exec(html);
  assert.ok(gradient, '必须输出 135° 对角（左上 → 右下）的 <linearGradient>');
  const [, gradientId, stops] = gradient;
  assert.match(gradientId, /^bot-avatar-grad-[0-9a-z]+$/, '渐变 id 必须由名字哈希派生');

  const stopTags = [...stops.matchAll(/<stop\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(stopTags.length, 2, '渐变必须恰有两个 stop');

  const tone = /stop-color="var\((--primary|--success|--warning)\)"/.exec(stopTags[0])?.[1];
  assert.ok(tone, '色相必须从 --primary / --success / --warning 三个语义 token 中选');
  assert.ok(stopTags[0].includes(`stop-color="var(${tone})"`), 'stop1 必须用选中的语义色相');
  assert.ok(stopTags[0].includes('stop-opacity="1"'), 'stop1 必须完全不透明');
  assert.ok(stopTags[1].includes(`stop-color="var(${tone})"`), 'stop2 必须与 stop1 同色');
  assert.ok(stopTags[1].includes('stop-opacity="0.62"'), 'stop2 必须淡到 0.62');

  assert.ok(html.includes(`fill="url(#${gradientId})"`), '图形必须引用自己的渐变 id');

  // 旧图案彻底退场：无几何三角/多边形、无黑瞳孔、无写死色值、无 --panel 底衬
  assert.equal(/<(path|polygon)\b/.test(html), false, '不得再渲染三角/六边形等几何图腾');
  assert.equal((html.match(/<circle\b/g) ?? []).length, 0, 'rounded 形态不得出现任何瞳孔圆');
  assert.equal(html.includes('#18181B'), false, '不得再写死瞳孔黑');
  assert.equal(html.includes('--panel'), false, '不得再铺 --panel 底衬');
});

test('首字母：displayName 优先、英文大写、中文原字、空名回退 A', () => {
  assert.match(renderBotAvatar('bot-x', 'alpha'), />A<\/text>/, 'displayName 的首字母必须转大写');
  assert.match(renderBotAvatar('bot-x'), />B<\/text>/, '无 displayName 时取 name 的首字母');
  assert.match(renderBotAvatar('arch', '老王'), />老<\/text>/, '中文直接取第一个汉字，不得转拼音');
  assert.match(renderBotAvatar('', ''), />A<\/text>/, '空名必须回退 A');
  assert.match(renderBotAvatar('   ', '   '), />A<\/text>/, '纯空白名必须回退 A');
  assert.ok(renderBotAvatar('bot', '👩‍💻 助手').includes('👩'), 'emoji 必须按码位取整个首字符，不得劈成半个代理对');
});

test('首字母按 HTML 转义输出，不得形成标签注入', () => {
  const html = renderBotAvatar('bot', '<b>x');
  assert.ok(html.includes('>&lt;</text>'), '首字母必须转义后落进 <text>');
  assert.equal(/<text[^>]*><b>/.test(html), false, '原始 < 不得直接拼进 <text>');
});

test('文字层：token 前景色、字号约边长 0.42、600 字重、水平垂直居中', () => {
  const html = renderBotAvatar('bot-alpha', 'Alpha');
  assert.match(
    html,
    /<text x="18" y="18" fill="var\(--primary-foreground\)" font-size="15" font-weight="600" text-anchor="middle" dominant-baseline="central"/,
    '36px 视口下字号应为 15（0.42 × 36），前景只走 --primary-foreground',
  );
});

test('shape：rounded 用 rx=8 圆角方，circle 用整圆，二者都填渐变', () => {
  const rounded = renderBotAvatar('bot-a', 'A');
  assert.match(rounded, /<rect width="36" height="36" rx="8" fill="url\(#bot-avatar-grad-/, '默认必须是 rx=8 圆角方');

  const circle = renderBotAvatar('bot-a', 'A', undefined, 36, 'circle');
  assert.match(circle, /<circle cx="18" cy="18" r="18" fill="url\(#bot-avatar-grad-/, 'circle 形态必须铺满整圆');
});

test('确定性：同名同图案（含大小写/空白归一），异名不共享渐变 id', () => {
  assert.equal(renderBotAvatar('bot-a', 'A'), renderBotAvatar('bot-a', 'A'), '同名同参必须逐字节一致');

  const idA = gradientIdOf(renderBotAvatar('bot-a'));
  const idB = gradientIdOf(renderBotAvatar('bot-b'));
  assert.ok(idA && idB, '两个头像都必须有渐变 id');
  assert.notEqual(idA, idB, '不同 Bot 不得复用同一个渐变 id（否则一个的配色会串到另一个）');

  assert.equal(
    gradientIdOf(renderBotAvatar('  Bot-A  ')),
    idA,
    '名字大小写与首尾空白必须归一，同一身份不得换色',
  );
});
