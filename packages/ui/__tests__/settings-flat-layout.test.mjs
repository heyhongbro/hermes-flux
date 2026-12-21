/**
 * 设置页扁平排版守卫（用户裁决 2026-12-01）。
 *
 * 【为什么单独成文件】
 *   `settings-modal.test.mjs` 已是冻结的存量超限文件（只降不升），扁平排版的新契约
 *   必须落在新模块里，否则门禁会因行数增长直接变红。
 *
 * 【本探针守什么】
 *   1. 静态区块零底色 / 零边框 / 零阴影：分区层次只由标题字阶与 24px 留白承担；
 *   2. 高亮只允许出现在 hover（--card-hover）与选中（--card-active）；
 *   3. 双栏同底色：左栏不得再有 border-r / bg-sidebar 造成的第二层色块；
 *   4. 零硬编码颜色：设置页组件只准引用语义 Token。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SETTINGS_DIR = path.resolve(import.meta.dirname, '../src/components-react/settings');
const PRIMITIVES_DIR = path.resolve(import.meta.dirname, '../src/components-react/primitives');
const readSettings = (file) => fs.readFileSync(path.join(SETTINGS_DIR, file), 'utf8');

test('分区骨架：SettingInset 零底色零内距、SettingRow 零分隔线、SettingSection 用留白承接分层', () => {
  const src = readSettings('SettingRow.tsx');
  const insetStart = src.indexOf('export function SettingInset');
  const insetEnd = src.indexOf('export function ', insetStart + 1);
  const insetSrc = src.slice(insetStart, insetEnd === -1 ? undefined : insetEnd);
  assert.ok(insetSrc.includes("cn('flex flex-col', className)"), 'SettingInset 必须零底色零内距');
  assert.equal(src.includes('surface-raised'), false, 'SettingInset 不得再消费派生底色');
  assert.equal(insetSrc.includes('rounded-panel'), false, 'SettingInset 无底色后不得再声明托盘圆角');
  assert.ok(
    src.includes('className="flex items-start justify-between gap-6 py-3"'),
    'SettingRow 只用 py-3 留白分格，不得再有行分隔线',
  );
  assert.ok(src.includes("cn('flex flex-col gap-4', className)"), 'SettingSection 用 16px 间距承接 24px 分区留白');
});

test('标题层级：分区标题 14px/600，且不自己叠分区留白', () => {
  const src = readSettings('SettingsSectionHeading.tsx');
  assert.ok(src.includes('text-section font-semibold'), '分区标题必须是 text-section（14px）+ 600');
  assert.equal(src.includes('text-title'), false, '不得回退到 16px：会显得压过正文');
  assert.equal(src.includes('mb-2'), false, '分区留白由父级 gap 提供，标题不得自带 mb');
});

test('双栏同底色：左栏去掉 border-r 与 bg-sidebar，导航只保留 hover / 选中高亮', () => {
  const src = readSettings('SettingsModal.tsx');
  assert.ok(src.includes('<aside className="flex w-56 shrink-0 flex-col">'), '左栏必须与右内容区同底色');
  assert.equal(src.includes('bg-sidebar'), false, '设置弹窗不得再出现 bg-sidebar 第二层色块');
  assert.ok(
    src.includes("selected ? 'bg-card-active text-foreground' : 'text-secondary-foreground hover:bg-card-hover hover:text-foreground'"),
    '导航选中（--card-active）与悬停（--card-hover）高亮必须保留',
  );
});

test('主题卡 / 活动卡 / 静态列表：零边框零阴影零底色，仅 hover 与选中出高亮', () => {
  const src = readSettings('SettingsModal.tsx') + readSettings('AppearanceSettingsPanel.tsx');
  assert.equal(src.includes('specular-top'), false, '主题卡不得再带受光线');
  assert.equal(src.includes('shadow-card'), false, '主题卡不得再带投影');
  assert.equal(src.includes('border-border-subtle surface-raised'), false, '主题卡不得再是「边框 + 派生底色」的卡片');
  assert.ok(
    src.includes("active ? 'bg-card-active text-foreground' : 'hover:bg-card-hover'"),
    '主题卡与活动卡：未选中零底色，仅悬停出 --card-hover、选中出 --card-active',
  );
  assert.equal(src.includes('border-b border-border-subtle'), false, '项目 / MCP 列表不得再用行分隔线');
  assert.ok(src.includes('level="flat"'), '项目 / MCP / 关于区块必须是 Surface 的 flat 档');
});

test('提供商行与网关行：flat 档 Surface + 悬停高亮，无 elevated / 派生底色', () => {
  const providers = readSettings('ProvidersAdminPanel.tsx');
  assert.ok(providers.includes('level="flat"'), 'ProviderRow 必须是 flat 档');
  assert.equal(providers.includes('elevated'), false, 'ProviderRow 不得再抬起阴影');
  assert.equal(providers.includes('surface-raised'), false, 'ProviderRow 不得再有派生底色');
  const surfaceSrc = fs.readFileSync(path.join(PRIMITIVES_DIR, 'Surface.tsx'), 'utf8');
  assert.ok(
    providers.includes('hover:bg-card-hover') ||
      (/\binteractive\b/.test(providers) && surfaceSrc.includes('hover:bg-card-hover')),
    'ProviderRow 的层级只能靠悬停高亮表达',
  );

  const gateway = readSettings('GatewaySettingsPanel.tsx');
  assert.ok(gateway.includes('level="flat"'), '网关行必须是 flat 档');
  assert.equal(gateway.includes('rounded-panel surface-raised'), false, '网关状态条不得再有派生底色');
});

test('网关作用域条与 BOT 面板：静态条不带卡片语言，名单列与内容区同底色', () => {
  const switcher = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components-react/patterns/GatewaySwitcher.tsx'),
    'utf8',
  );
  const modal = readSettings('SettingsModal.tsx');
  assert.equal(switcher.includes('surface-raised'), false, '网关作用域条不得再有派生底色');
  assert.ok(modal.includes("fillHeight ? 'px-6 py-2 shrink-0' : 'py-2'"), '作用域条只保留紧凑留白');
  assert.equal(modal.includes('border-b border-border-subtle'), false, '作用域条不得再画底部切割线');

  const bot = readSettings('BotManagerView.tsx');
  assert.equal(bot.includes('bg-sidebar'), false, 'BOT 名单列不得再与内容区异色');
  assert.equal(bot.includes('rounded-panel surface-raised'), false, 'BOT 错误 / 确认条不得再套卡片');
});

test('Surface 原子：flat 档已登记，且显式透明不借用父级色块', () => {
  const src = fs.readFileSync(path.join(PRIMITIVES_DIR, 'Surface.tsx'), 'utf8');
  assert.ok(src.includes("| 'flat'"), 'SurfaceLevel 必须包含 flat');
  assert.ok(src.includes("flat: 'bg-transparent'"), 'flat 档必须显式 bg-transparent');
});

test('零硬编码颜色：设置页组件只引用语义 Token', () => {
  for (const file of fs.readdirSync(SETTINGS_DIR).filter((name) => name.endsWith('.tsx'))) {
    const src = readSettings(file);
    const hex = src.match(/#[0-9a-fA-F]{3,8}\b/);
    assert.equal(hex, null, `${file} 出现硬编码色值 ${hex?.[0]}`);
    const rgb = src.match(/\brgba?\(/);
    assert.equal(rgb, null, `${file} 出现硬编码 rgba() 色值`);
  }
});
