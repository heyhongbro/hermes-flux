import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ConstellationNodeDetailDialog,
  McpAddDialog,
  McpRemoveConfirmDialog,
  SkillDetailDialog,
  SkillInstallDialog,
  SwitchDefaultProviderDialog,
  setLocale,
  t,
} from '../dist/index.js';
import { SKINS } from '../dist/tokens/skins.js';
import { FilterTabs } from '../dist/components-react/patterns/FilterTabs.js';
import { ModelSearchBar } from '../dist/components-react/patterns/ModelSelector.js';
import { SkillMarkdownView } from '../dist/components-react/patterns/SkillMarkdownView.js';
import { AddProviderDialog } from '../dist/components-react/settings/AddProviderDialog.js';
import { BotAvatarToggle } from '../dist/components-react/settings/BotAvatarToggle.js';
import { InlineStrip } from '../dist/components-react/settings/InlineStrip.js';
import { LoadBoundary } from '../dist/components-react/settings/LoadBoundary.js';
import { LoginPanel } from '../dist/components-react/settings/LoginPanel.js';
import { findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import {
  makeProviderViews,
  makeSettingsActions,
  makeSettingsSnapshot,
  mountWithRefs,
  withDomGlobals,
} from './helpers/mobilePageFixtures.mjs';

function assertZeroSurfaceRaisedHtml(html, context) {
  assert.equal(/surface-raised/.test(html), false, `${context}: 不得渲染 surface-raised`);
}

function assertL1SurfaceTree(tree, context) {
  const surfaces = findAll(tree, (n) => n.props?.['data-atom'] === 'surface');
  assert.ok(surfaces.length >= 1, `${context}: 须使用 canonical <Surface> 原语`);
  for (const s of surfaces) {
    const cls = String(s.props?.className ?? '');
    assert.match(cls, /\bbg-card\b/, `${context}: Surface 必须使用 L1 bg-card`);
    assert.match(cls, /\bborder-border-subtle\b/, `${context}: Surface 必须包含 border-border-subtle`);
  }
  assert.equal(
    findAll(tree, (n) => String(n.props?.className ?? '').includes('surface-raised')).length,
    0,
    `${context}: 不得出现 surface-raised`,
  );
}

test('TC-L2-DS-01a · 两套主题均满足 --card !== --background，且次级组件（InlineStrip / LoginPanel / LoadBoundary / BotAvatarToggle / SkillMarkdownView / FilterTabs / ModelSearchBar）严格对齐规范', () => {
  setLocale('zh-CN');

  for (const skinId of ['obsidian-gold', 'jade-white']) {
    const skin = SKINS[skinId];
    assert.ok(skin, `Skin ${skinId} must exist`);
    assert.notEqual(skin.slots['--card'], skin.slots['--background'], `${skinId}: --card 必须与 --background 拉开层级`);
  }

  const stripHtml = renderToStaticMarkup(
    React.createElement(
      InlineStrip,
      { label: 'OAuth Strip', surface: 'card' },
      React.createElement('span', null, 'child'),
    ),
  );
  assert.match(stripHtml, /data-atom="surface"/);
  assert.match(stripHtml, /\bbg-card\b/);
  assert.match(stripHtml, /\bborder-border-subtle\b/);
  assert.match(stripHtml, /specular-top/);
  assertZeroSurfaceRaisedHtml(stripHtml, 'InlineStrip(surface="card")');

  const tabsHtml = renderToStaticMarkup(
    React.createElement(FilterTabs, {
      ariaLabel: 'Provider tabs',
      variant: 'underline',
      density: 'mobile',
      value: 'all',
      options: [
        { id: 'all', label: 'All', count: 8, dataFilter: 'all' },
        { id: 'alt', label: 'Alt', count: 7, dataFilter: 'alt' },
      ],
      onChange: () => {},
    }),
  );
  assert.match(tabsHtml, /role="tablist"/);
  assert.match(tabsHtml, /data-provider-filter="all"/);
  assert.match(tabsHtml, /data-density="mobile"/);

  const searchHtml = renderToStaticMarkup(
    React.createElement(ModelSearchBar, {
      value: 'gpt',
      onChange: () => {},
      placeholder: 'Search models',
      density: 'mobile',
      disabled: true,
    }),
  );
  assert.match(searchHtml, /rounded-card border border-border bg-input/);
  assert.match(searchHtml, /min-h-11/);
  assert.doesNotMatch(searchHtml, /surface-inset/);

  const mdHtml = renderToStaticMarkup(
    React.createElement(SkillMarkdownView, {
      markdown: '---\nname: sample\ncategory: ops\n---\n# Heading',
      viewMode: 'rendered',
      surface: 'card',
    }),
  );
  assert.match(mdHtml, /data-atom="surface"/);
  assert.match(mdHtml, /\bbg-card\b/);
  assertZeroSurfaceRaisedHtml(mdHtml, 'SkillMarkdownView(surface="card")');

  for (const loginCase of [
    { status: 'approved', flow: 'device_code' },
    { status: 'failed', flow: 'device_code', message: 'Denied' },
    { status: 'cancelled', flow: 'device_code' },
    { status: 'pending', flow: 'pkce', userCode: 'ABCD-1234', verificationUrl: 'https://auth.example.com' },
  ]) {
    const loginHtml = renderToStaticMarkup(
      React.createElement(LoginPanel, {
        surface: 'card',
        density: 'mobile',
        state: {
          providerId: 'openai',
          sessionId: 'sess-1',
          flow: loginCase.flow,
          userCode: loginCase.userCode ?? '',
          verificationUrl: loginCase.verificationUrl ?? '',
          status: loginCase.status,
          message: loginCase.message ?? '',
          pending: loginCase.status === 'pending',
          submittingCallback: false,
        },
        onCancel: () => {},
        onDismiss: () => {},
        onCopy: () => {},
        onSubmitCallback: () => {},
      }),
    );
    assertZeroSurfaceRaisedHtml(loginHtml, `LoginPanel(${loginCase.status})`);
    assert.match(loginHtml, /data-atom="surface"/);
    assert.match(loginHtml, /\bbg-card\b/);
    assert.match(loginHtml, /min-h-11|after:-inset-y-2/);
  }

  for (const lbState of [
    { status: 'loading' },
    { status: 'error', message: 'Timeout' },
    { status: 'ready', data: [] },
  ]) {
    const lbHtml = renderToStaticMarkup(
      React.createElement(LoadBoundary, {
        state: lbState,
        onRetry: () => {},
        emptyLabel: 'Nothing yet',
        density: 'mobile',
        surface: 'card',
        children: () => null,
      }),
    );
    assertZeroSurfaceRaisedHtml(lbHtml, `LoadBoundary(${lbState.status})`);
    assert.match(lbHtml, /data-atom="surface"/);
    assert.match(lbHtml, /\bbg-card\b/);
    assert.match(lbHtml, /\bborder-border-subtle\b/);
    if (lbState.status === 'ready') {
      assert.match(lbHtml, /data-pattern="empty-state"/);
      assert.match(lbHtml, /Nothing yet/);
    }
    if (lbState.status === 'error') {
      assert.match(lbHtml, /min-h-11|after:-inset-y-2/);
      assert.match(lbHtml, /data-density="mobile"/);
    }
  }

  const botCheckedHtml = renderToStaticMarkup(
    React.createElement(BotAvatarToggle, {
      profile: 'default',
      displayName: 'Default Bot',
      checked: true,
      size: 'compact',
      onToggle: () => {},
    }),
  );
  assert.match(botCheckedHtml, /border-border-subtle bg-card-active/);
  assert.doesNotMatch(botCheckedHtml, /border-transparent/);
  assert.doesNotMatch(botCheckedHtml, /shadow-card/);
  assert.doesNotMatch(botCheckedHtml, /<label[^>]*bg-popover/);

  const botUncheckedHtml = renderToStaticMarkup(
    React.createElement(BotAvatarToggle, {
      profile: 'default',
      displayName: 'Default Bot',
      checked: false,
      size: 'compact',
      onToggle: () => {},
    }),
  );
  assert.match(botUncheckedHtml, /border-transparent/);
  assert.doesNotMatch(botUncheckedHtml, /bg-card-active/);
});

test('TC-L2-DS-01b · 全量 7 个移动端 full-page 组件多分支（正常 / 报错 / 空态 / selectedPreset / confirmDelete / YAML frontmatter）零 surface-raised 且桌面端保真', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  const views = makeProviderViews({ altCount: 7, includeSecondGroup: true });

  // 1. SwitchDefaultProviderDialog (page: multi + confirmRequired; desktop: retains ModalShell + surface-raised)
  const swMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: views[0],
      allViews: views,
      onConfirm: async () => ({ ok: false, confirmRequired: true, message: 'Costly model' }),
    }),
  );
  assertL1SurfaceTree(swMount.tree, 'SwitchDefaultProviderDialog(page)');
  await findByTestId(swMount.tree, 'switch-default-confirm-btn').props.onClick();
  await flushMicrotasks();
  swMount.rerender();
  assertL1SurfaceTree(swMount.tree, 'SwitchDefaultProviderDialog(page, confirmRequired)');
  swMount.unmount();

  const swDesktopHtml = renderToStaticMarkup(
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'dialog',
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: views[0],
      allViews: views,
      onConfirm: async () => ({ ok: true }),
    }),
  );
  assert.match(swDesktopHtml, /surface-raised/);
  assert.match(swDesktopHtml, /role="dialog"/);

  // 2. AddProviderDialog (page: loading/error/empty/ready subscription + custom + non-ok ProbeLine; desktop retains dialog + surface-raised)
  for (const catalogState of [{ status: 'loading' }, { status: 'error', message: 'Catalog timeout' }]) {
    const subStateSnap = makeSettingsSnapshot({ subscriptionCatalog: catalogState });
    const subStateHtml = renderToStaticMarkup(
      React.createElement(AddProviderDialog, {
        open: true,
        presentation: 'page',
        defaultTab: 'subscription',
        onClose: () => {},
        bots: subStateSnap.bots,
        defaultProfile: 'default',
        snapshot: subStateSnap,
        actions: makeSettingsActions(),
        editing: null,
      }),
    );
    assertZeroSurfaceRaisedHtml(subStateHtml, `AddProviderDialog(page sub ${catalogState.status})`);
    assert.match(subStateHtml, /data-atom="surface"/);
    assert.match(subStateHtml, /\bbg-card\b/);
  }

  const addSubEmptySnap = makeSettingsSnapshot({
    subscriptionCatalog: { status: 'ready', data: [] },
  });
  const addActions = makeSettingsActions({
    onProbeEndpoint: async () => ({ kind: 'unreachable', message: 'ECONNREFUSED' }),
  });
  const addMount = mountWithRefs(() =>
    React.createElement(AddProviderDialog, {
      open: true,
      presentation: 'page',
      defaultTab: 'subscription',
      onClose: () => {},
      bots: addSubEmptySnap.bots,
      defaultProfile: 'default',
      snapshot: addSubEmptySnap,
      actions: addActions,
      editing: null,
    }),
  );
  assert.ok(findAll(addMount.tree, (n) => n.props?.['data-pattern'] === 'empty-state').length >= 1, 'AddProviderDialog 空订阅应使用 EmptyState');
  assertL1SurfaceTree(addMount.tree, 'AddProviderDialog(page subscription empty)');
  findByTestId(addMount.tree, 'provider-step-back').props.onClick();
  addMount.rerender();
  findByTestId(addMount.tree, 'provider-tab-custom').props.onClick();
  addMount.rerender();
  // 连接步骤直接在页面排版，只有探测报错才显示 L1 卡片。
  assert.equal(findByTestId(addMount.tree, 'provider-add-dialog').props['data-step'], 'connection');
  assert.equal(findAll(addMount.tree, (n) => n.props?.['data-atom'] === 'surface').length, 0);
  assert.equal(findAll(addMount.tree, (n) => String(n.props?.className ?? '').includes('surface-raised')).length, 0);
  assert.equal(findByTestId(addMount.tree, 'provider-next-model').props.disabled, true);
  const urlInp = findAll(addMount.tree, (n) => n.props?.id === 'provider-endpoint-url')[0];
  const keyInp = findAll(addMount.tree, (n) => n.props?.id === 'provider-endpoint-key')[0];
  urlInp.props.onChange({ target: { value: 'https://probe.example.com/v1' } });
  keyInp.props.onChange({ target: { value: 'sk-probe' } });
  addMount.rerender();
  await findByTestId(addMount.tree, 'provider-probe-btn').props.onClick();
  await flushMicrotasks();
  addMount.rerender();
  assert.ok(findAll(addMount.tree, (n) => n.props?.role === 'alert' && JSON.stringify(n.props?.children ?? '').includes('ECONNREFUSED')).length >= 1, '非 ok ProbeLine 须渲染 alert');
  assertL1SurfaceTree(addMount.tree, 'AddProviderDialog(page probe unreachable)');
  addMount.unmount();

  const addSubReadySnap = makeSettingsSnapshot({
    subscriptionCatalog: {
      status: 'ready',
      data: [{ id: 'anthropic', name: 'Anthropic', loggedIn: false, flow: 'external', cliCommand: 'hermes auth login' }],
    },
  });
  const addSubMount = mountWithRefs(() =>
    React.createElement(AddProviderDialog, {
      open: true,
      presentation: 'page',
      defaultTab: 'subscription',
      onClose: () => {},
      bots: addSubReadySnap.bots,
      defaultProfile: 'default',
      snapshot: addSubReadySnap,
      actions: addActions,
      editing: null,
    }),
  );
  assertL1SurfaceTree(addSubMount.tree, 'AddProviderDialog(page subscription ready)');
  addSubMount.unmount();

  const addDesktopHtml = renderToStaticMarkup(
    React.createElement(AddProviderDialog, {
      open: true,
      presentation: 'dialog',
      defaultTab: 'subscription',
      onClose: () => {},
      bots: addSubReadySnap.bots,
      defaultProfile: 'default',
      snapshot: addSubReadySnap,
      actions: addActions,
      editing: null,
    }),
  );
  assert.match(addDesktopHtml, /role="dialog"/);
  assert.match(addDesktopHtml, /surface-raised/);

  // 3. SkillInstallDialog (page: loading, rows, empty, error; desktop retains dialog + surface-raised)
  const emptyInstalled = new Set();
  const siRowsSearch = async () => ({
    ok: true,
    data: { rows: [{ name: 'git-changelog', identifier: 'official/git-changelog', description: 'Changelog', source: 'official', installed: false }], page: 1, totalPages: 1, total: 1 },
  });
  const siRowsMount = mountWithRefs(() =>
    React.createElement(SkillInstallDialog, {
      open: true,
      presentation: 'page',
      targetProfile: 'default',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: siRowsSearch,
    }),
  );
  assertL1SurfaceTree(siRowsMount.tree, 'SkillInstallDialog(page loading)');
  await flushMicrotasks();
  siRowsMount.rerender();
  assertL1SurfaceTree(siRowsMount.tree, 'SkillInstallDialog(page rows)');
  siRowsMount.unmount();

  const siErrSearch = async () => ({ ok: false, message: 'Hub unreachable' });
  const siErrMount = mountWithRefs(() =>
    React.createElement(SkillInstallDialog, {
      open: true,
      presentation: 'page',
      targetProfile: 'default',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: siErrSearch,
    }),
  );
  await flushMicrotasks();
  siErrMount.rerender();
  assertL1SurfaceTree(siErrMount.tree, 'SkillInstallDialog(page error)');
  siErrMount.unmount();

  const siEmptySearch = async () => ({ ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } });
  const siEmptyMount = mountWithRefs(() =>
    React.createElement(SkillInstallDialog, {
      open: true,
      presentation: 'page',
      targetProfile: 'default',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: siEmptySearch,
    }),
  );
  await flushMicrotasks();
  siEmptyMount.rerender();
  assert.ok(findAll(siEmptyMount.tree, (n) => n.props?.['data-pattern'] === 'empty-state').length >= 1, 'SkillInstallDialog 空态应使用 EmptyState');
  assertL1SurfaceTree(siEmptyMount.tree, 'SkillInstallDialog(page empty)');
  siEmptyMount.unmount();

  const siDesktopMount = mountWithRefs(() =>
    React.createElement(SkillInstallDialog, {
      open: true,
      presentation: 'dialog',
      targetProfile: 'default',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: siRowsSearch,
    }),
  );
  await flushMicrotasks();
  siDesktopMount.rerender();
  assert.ok(findAll(siDesktopMount.tree, (n) => n.props?.role === 'dialog').length >= 1);
  assert.ok(findAll(siDesktopMount.tree, (n) => String(n.props?.className ?? '').includes('surface-raised')).length >= 1);
  siDesktopMount.unmount();

  // 4. SkillDetailDialog (page: YAML frontmatter, empty, error; desktop retains dialog + surface-raised)
  const sdInspectOk = async () => ({ ok: true, data: { name: 'echo-skill', markdown: '---\nname: echo-skill\n---\n# Echo' } });
  const sdMount = mountWithRefs(() =>
    React.createElement(SkillDetailDialog, {
      skillName: 'echo-skill',
      presentation: 'page',
      targetProfile: 'default',
      onClose: () => {},
      onInspectSkill: sdInspectOk,
    }),
  );
  await flushMicrotasks();
  sdMount.rerender();
  assertL1SurfaceTree(sdMount.tree, 'SkillDetailDialog(page frontmatter)');
  sdMount.unmount();

  const sdInspectErr = async () => ({ ok: false, message: 'Inspect failed' });
  const sdErrMount = mountWithRefs(() =>
    React.createElement(SkillDetailDialog, {
      skillName: 'err-skill',
      presentation: 'page',
      targetProfile: 'default',
      onClose: () => {},
      onInspectSkill: sdInspectErr,
    }),
  );
  await flushMicrotasks();
  sdErrMount.rerender();
  assert.ok(findAll(sdErrMount.tree, (n) => n.props?.role === 'alert').length >= 1);
  assertL1SurfaceTree(sdErrMount.tree, 'SkillDetailDialog(page error)');
  sdErrMount.unmount();

  const sdInspectEmpty = async () => ({ ok: true, data: { name: 'empty-skill', markdown: '' } });
  const sdEmptyMount = mountWithRefs(() =>
    React.createElement(SkillDetailDialog, {
      skillName: 'empty-skill',
      presentation: 'page',
      targetProfile: 'default',
      onClose: () => {},
      onInspectSkill: sdInspectEmpty,
    }),
  );
  await flushMicrotasks();
  sdEmptyMount.rerender();
  assert.ok(findAll(sdEmptyMount.tree, (n) => n.props?.['data-pattern'] === 'empty-state').length >= 1);
  assertL1SurfaceTree(sdEmptyMount.tree, 'SkillDetailDialog(page empty)');
  sdEmptyMount.unmount();

  const sdDesktopMount = mountWithRefs(() =>
    React.createElement(SkillDetailDialog, {
      skillName: 'echo-skill',
      presentation: 'dialog',
      targetProfile: 'default',
      onClose: () => {},
      onInspectSkill: sdInspectOk,
    }),
  );
  await flushMicrotasks();
  sdDesktopMount.rerender();
  assert.ok(findAll(sdDesktopMount.tree, (n) => n.props?.role === 'dialog').length >= 1);
  assert.ok(findAll(sdDesktopMount.tree, (n) => String(n.props?.className ?? '').includes('surface-raised')).length >= 1);
  sdDesktopMount.unmount();

  // 5. McpAddDialog (page: loading, catalog + selectedPreset, custom form + error, catalog error, empty; desktop retains dialog + surface-raised)
  const mcpFetchCatalogOk = async () => ({
    ok: true,
    items: [{ name: 'postgres', transport: 'stdio', description: 'PG', requires: ['POSTGRES_URL'], installed: false }],
  });
  const mcpAddServerNoop = async () => ({ ok: true });
  const mcpMount = mountWithRefs(() =>
    React.createElement(McpAddDialog, {
      open: true,
      presentation: 'page',
      targetProfile: 'default',
      targetLabel: '大总管',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onFetchCatalog: mcpFetchCatalogOk,
      onAddServer: mcpAddServerNoop,
    }),
  );
  assertL1SurfaceTree(mcpMount.tree, 'McpAddDialog(page loading)');
  await flushMicrotasks();
  mcpMount.rerender();
  assertL1SurfaceTree(mcpMount.tree, 'McpAddDialog(page catalog)');
  const installPresetBtn = findAll(mcpMount.tree, (n) => n.type === 'button' && JSON.stringify(n.props?.children ?? '').includes(t('bot.mcpPresetInstall')))[0];
  assert.ok(installPresetBtn);
  installPresetBtn.props.onClick();
  mcpMount.rerender();
  assertL1SurfaceTree(mcpMount.tree, 'McpAddDialog(page selectedPreset)');
  findAll(mcpMount.tree, (n) => n.props?.['data-segmented-value'] === 'custom')[0].props.onClick();
  mcpMount.rerender();
  assertL1SurfaceTree(mcpMount.tree, 'McpAddDialog(page custom form)');
  const mcpSubmitBtn = findAll(mcpMount.tree, (n) => n.type === 'button' && JSON.stringify(n.props?.children ?? '').includes(t('bot.mcpAddSubmit'))).pop();
  assert.ok(mcpSubmitBtn);
  mcpSubmitBtn.props.onClick();
  await flushMicrotasks();
  mcpMount.rerender();
  assert.ok(findAll(mcpMount.tree, (n) => n.props?.role === 'alert').length >= 1);
  assertL1SurfaceTree(mcpMount.tree, 'McpAddDialog(page custom validation error)');
  mcpMount.unmount();

  const mcpFetchErr = async () => ({ ok: false, message: 'Catalog unreachable' });
  const mcpErrMount = mountWithRefs(() =>
    React.createElement(McpAddDialog, {
      open: true,
      presentation: 'page',
      targetProfile: 'default',
      targetLabel: '大总管',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onFetchCatalog: mcpFetchErr,
    }),
  );
  await flushMicrotasks();
  mcpErrMount.rerender();
  assertL1SurfaceTree(mcpErrMount.tree, 'McpAddDialog(page catalog error)');
  mcpErrMount.unmount();

  const mcpFetchEmpty = async () => ({ ok: true, items: [] });
  const mcpEmptyMount = mountWithRefs(() =>
    React.createElement(McpAddDialog, {
      open: true,
      presentation: 'page',
      targetProfile: 'default',
      targetLabel: '大总管',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onFetchCatalog: mcpFetchEmpty,
    }),
  );
  await flushMicrotasks();
  mcpEmptyMount.rerender();
  assert.ok(findAll(mcpEmptyMount.tree, (n) => n.props?.['data-pattern'] === 'empty-state').length >= 1);
  assertL1SurfaceTree(mcpEmptyMount.tree, 'McpAddDialog(page empty)');
  mcpEmptyMount.unmount();

  const mcpDesktopMount = mountWithRefs(() =>
    React.createElement(McpAddDialog, {
      open: true,
      presentation: 'dialog',
      targetProfile: 'default',
      targetLabel: '大总管',
      installedNames: emptyInstalled,
      onClose: () => {},
      onNotify: () => {},
      onFetchCatalog: mcpFetchCatalogOk,
    }),
  );
  await flushMicrotasks();
  mcpDesktopMount.rerender();
  assert.ok(findAll(mcpDesktopMount.tree, (n) => n.props?.role === 'dialog').length >= 1);
  assert.ok(findAll(mcpDesktopMount.tree, (n) => String(n.props?.className ?? '').includes('surface-raised')).length >= 1);
  mcpDesktopMount.unmount();

  // 6. McpRemoveConfirmDialog (page: card surface & flex-col-reverse order; desktop retains ModalShell)
  const rmHtml = renderToStaticMarkup(
    React.createElement(McpRemoveConfirmDialog, {
      serverName: 'github',
      presentation: 'page',
      busy: false,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.match(rmHtml, /data-atom="surface"/);
  assert.match(rmHtml, /\bbg-card\b/);
  assertZeroSurfaceRaisedHtml(rmHtml, 'McpRemoveConfirmDialog(page)');
  assert.match(rmHtml, /flex-col-reverse/);

  const rmDesktopHtml = renderToStaticMarkup(
    React.createElement(McpRemoveConfirmDialog, {
      serverName: 'github',
      presentation: 'dialog',
      busy: false,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.match(rmDesktopHtml, /role="dialog"/);

  // 7. ConstellationNodeDetailDialog (page: YAML frontmatter + confirmDelete opened + error; desktop retains dialog + surface-raised)
  const cdDeleteNode = async () => ({ ok: true });
  const cdClose = () => {};
  const cdRelNode = () => {};
  const cdSelDetail = () => {};
  const cdNode = {
    id: 'skill:deploy-check',
    kind: 'skill',
    label: 'Deploy Check',
    fullLabel: 'skill:deploy-check',
    category: 'ops',
    description: 'Verify health',
    preview: '# Preview',
    uses: 1,
    date: '2026-12-18',
  };
  const cdDetailReady = {
    status: 'ready',
    id: 'skill:deploy-check',
    profile: 'default',
    content: '---\nname: deploy-check\n---\n# Deploy',
  };
  const cdRelated = [{ id: 'skill:other', label: 'Other', uses: 2 }];
  const cdMount = mountWithRefs(() =>
    React.createElement(ConstellationNodeDetailDialog, {
      open: true,
      variant: 'mobile',
      presentation: 'page',
      node: cdNode,
      targetProfile: 'default',
      learningDetail: cdDetailReady,
      relatedSkills: cdRelated,
      testIdPrefix: 'mobile-constellation',
      onClose: cdClose,
      onSelectRelatedNode: cdRelNode,
      onSelectNodeDetail: cdSelDetail,
      onDeleteNode: cdDeleteNode,
    }),
  );
  assertL1SurfaceTree(cdMount.tree, 'ConstellationNodeDetailDialog(page frontmatter)');
  findByTestId(cdMount.tree, 'mobile-constellation-delete').props.onClick();
  cdMount.rerender();
  assertL1SurfaceTree(cdMount.tree, 'ConstellationNodeDetailDialog(page confirmDelete)');
  cdMount.unmount();

  const cdDesktopHtml = renderToStaticMarkup(
    React.createElement(ConstellationNodeDetailDialog, {
      open: true,
      variant: 'desktop',
      presentation: 'dialog',
      node: cdNode,
      targetProfile: 'default',
      learningDetail: cdDetailReady,
      relatedSkills: cdRelated,
      testIdPrefix: 'desktop-constellation',
      onClose: cdClose,
      onSelectRelatedNode: cdRelNode,
      onSelectNodeDetail: cdSelDetail,
    }),
  );
  assert.match(cdDesktopHtml, /role="dialog"/);
  assert.match(cdDesktopHtml, /surface-raised/);

  const cdErrHtml = renderToStaticMarkup(
    React.createElement(ConstellationNodeDetailDialog, {
      open: true,
      variant: 'mobile',
      presentation: 'page',
      node: {
        id: 'memory:m1',
        kind: 'memory',
        label: 'Memory 1',
        fullLabel: 'memory:m1',
        category: 'memory',
        description: 'Memo',
        preview: '',
        uses: 0,
        date: '2026-12-18',
      },
      targetProfile: 'default',
      learningDetail: { status: 'error', id: 'memory:m1', profile: 'default', message: 'Read failed' },
      relatedSkills: [],
      testIdPrefix: 'mobile-constellation',
      onClose: () => {},
      onSelectRelatedNode: () => {},
      onSelectNodeDetail: () => {},
    }),
  );
  assertZeroSurfaceRaisedHtml(cdErrHtml, 'ConstellationNodeDetailDialog(page error)');
  assert.match(cdErrHtml, /data-atom="surface"/);
  assert.match(cdErrHtml, /bg-card/);
}));
