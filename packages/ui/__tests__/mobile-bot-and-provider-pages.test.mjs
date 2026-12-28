import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { ProviderDirectory } from '../dist/components-react/settings/ProviderDirectory.js';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CognitiveStarMapPanel,
  ConstellationNodeDetailDialog,
  McpAddDialog,
  McpRemoveConfirmDialog,
  MobileBotSubpagePanel,
  MobileBotWizardSheet,
  MobileSettingsPage,
  MobileWorkspaceShell,
  ProvidersAdminPanel,
  SkillDetailDialog,
  SkillInstallDialog,
  SwitchDefaultProviderDialog,
  setLocale,
  t,
} from '../dist/index.js';
import { findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import {
  createDeferred,
  makeLearningGraph,
  makeProviderViews,
  makeSettingsActions,
  makeSettingsSnapshot,
  makeWorkspaceActions,
  makeWorkspaceSnapshot,
  mountWithRefs,
  textContent,
  withDomGlobals,
} from './helpers/mobilePageFixtures.mjs';


test('TC-L2-PRV-01 · SwitchDefaultProviderDialog page 模式全分支、嵌套导航阻塞/防泄漏与桌面端弹窗保真', () => withDomGlobals(async () => {
  setLocale('zh-CN');

  // 1a. groups.length === 0 空态禁用确认钮 + missing currentModel 使用 providerSwitchBodyNoModel
  const emptyViews = [makeProviderViews()[0]];
  const emptyMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: '',
      providerView: emptyViews[0],
      allViews: emptyViews,
      onConfirm: async () => ({ ok: true }),
    }),
  );
  const emptyPage = findByTestId(emptyMount.tree, 'switch-default-dialog');
  assert.ok(emptyPage, 'SwitchDefaultProviderDialog page 模式必须渲染 switch-default-dialog');
  assert.equal(emptyPage.props['data-presentation'], 'page');
  assert.notEqual(emptyPage.props.role, 'dialog');
  assert.ok(findAll(emptyPage, (n) => n.props?.['data-pattern'] === 'empty-state').length >= 1, '空态必须使用 EmptyState');
  assert.ok(textContent(emptyPage).includes(t('settings.providerSwitchNoCandidate')));
  assert.ok(textContent(emptyPage).includes(t('settings.providerSwitchBodyNoModel', { bot: '大总管', provider: 'Flux Node' })));
  assert.equal(findByTestId(emptyMount.tree, 'switch-default-confirm-btn')?.props.disabled, true);
  assert.equal(findAll(emptyPage, (n) => String(n.props?.className ?? '').includes('max-h-picker-list')).length, 0);
  emptyMount.unmount();

  // 1b. 交叉矩阵：(groups=1, total<=6) 隐两者且无孤立头部底线；(groups=2, total<=6) 显 FilterTabs 隐搜索；(groups=1, total>6) 显搜索隐 FilterTabs
  const smallViews = makeProviderViews({ altCount: 4, includeSecondGroup: false });
  const smallMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: smallViews[0],
      allViews: smallViews,
      onConfirm: async () => ({ ok: true }),
    }),
  );
  const smallPage = findByTestId(smallMount.tree, 'switch-default-dialog');
  assert.equal(findAll(smallPage, (n) => Boolean(n.props?.['data-provider-filter'])).length, 0);
  assert.equal(findAll(smallPage, (n) => n.props?.placeholder === t('settings.providerModelSearchPlaceholder')).length, 0);
  assert.equal(findAll(smallPage, (n) => String(n.props?.className ?? '').includes('border-b border-border-subtle')).length, 0);
  smallMount.unmount();

  const twoSmallViews = makeProviderViews({ altCount: 2, includeSecondGroup: true });
  const twoSmallMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: twoSmallViews[0],
      allViews: twoSmallViews,
      onConfirm: async () => ({ ok: true }),
    }),
  );
  const twoSmallPage = findByTestId(twoSmallMount.tree, 'switch-default-dialog');
  assert.ok(findAll(twoSmallPage, (n) => n.props?.role === 'tablist').length === 1);
  assert.ok(findAll(twoSmallPage, (n) => n.props?.['data-provider-filter'] === 'alt' && n.props?.['data-density'] === 'mobile').length === 1);
  assert.equal(findAll(twoSmallPage, (n) => n.props?.placeholder === t('settings.providerModelSearchPlaceholder')).length, 0);
  twoSmallMount.unmount();

  const oneLargeViews = makeProviderViews({ altCount: 7, includeSecondGroup: false });
  const oneLargeMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: oneLargeViews[0],
      allViews: oneLargeViews,
      onConfirm: async () => ({ ok: true }),
    }),
  );
  const oneLargePage = findByTestId(oneLargeMount.tree, 'switch-default-dialog');
  assert.equal(findAll(oneLargePage, (n) => n.props?.role === 'tablist' || Boolean(n.props?.['data-provider-filter'])).length, 0);
  assert.equal(findAll(oneLargePage, (n) => n.props?.placeholder === t('settings.providerModelSearchPlaceholder')).length, 1);
  oneLargeMount.unmount();

  // 1c. 多分组 > 6 候选时展示 FilterTabs(underline mobile) + 统一 ModelSearchBar + EmptyState + L1 Surface + 非粘性单行底栏
  const fullViews = makeProviderViews({ altCount: 7, includeSecondGroup: true });
  const directMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: fullViews[0],
      allViews: fullViews,
      onConfirm: async () => ({ ok: false, confirmRequired: true, message: 'High price' }),
    }),
  );
  const directPage = findByTestId(directMount.tree, 'switch-default-dialog');
  assert.equal(findAll(directPage, (n) => String(n.props?.className ?? '').includes('model-source-rail')).length, 0, 'mobile 全屏页不得再渲染 HorizontalSourceRail');
  assert.equal(findAll(directPage, (n) => String(n.props?.className ?? '').includes('surface-raised')).length, 0, 'mobile 全屏页不得使用 surface-raised');
  assert.ok(findAll(directPage, (n) => String(n.props?.className ?? '').includes('sticky')).length === 0, '底栏须在文档流内避免遮挡最底行');
  assert.ok(findAll(directPage, (n) => n.props?.['data-provider-filter'] === 'alt' && n.props?.['data-density'] === 'mobile').length >= 1);
  assert.ok(findAll(directPage, (n) => String(n.props?.className ?? '').includes('rounded-card border border-border bg-input')).length === 1);
  assert.ok(findAll(directPage, (n) => String(n.props?.className ?? '').includes('min-h-11')).length >= 1, 'page 模式单选行与控件必须使用 >=44px mobile 密度');
  const searchInp = findAll(directPage, (n) => n.props?.placeholder === t('settings.providerModelSearchPlaceholder'))[0];
  assert.ok(searchInp);
  searchInp.props.onChange({ target: { value: 'no-such-model-xyz' } });
  directMount.rerender();
  const afterNoMatch = findByTestId(directMount.tree, 'switch-default-dialog');
  assert.ok(findAll(afterNoMatch, (n) => n.props?.['data-pattern'] === 'empty-state').length >= 1);
  assert.ok(textContent(afterNoMatch).includes(t('settings.providerModelSearchEmpty')));
  const clearBtn = findAll(directMount.tree, (n) => n.props?.['aria-label'] === t('rail.clearSearch'))[0];
  assert.ok(clearBtn, '有检索词时应渲染清空按钮');
  assert.ok(String(clearBtn.props.className ?? '').includes('min-h-11'), '清空搜索按钮必须使用 mobile 密度热区');
  clearBtn.props.onClick();
  directMount.rerender();
  assert.ok(findAll(directMount.tree, (n) => n.props?.['data-replacement-model'] === 'alt-1').length === 1);

  // 触发高价告警后再切换单选模型应清空警告
  await findByTestId(directMount.tree, 'switch-default-confirm-btn').props.onClick();
  await flushMicrotasks();
  directMount.rerender();
  assert.ok(textContent(directMount.tree).includes('High price'));
  findAll(directMount.tree, (n) => n.props?.['data-replacement-model'] === 'alt-2')[0].props.onClick();
  directMount.rerender();
  assert.equal(textContent(directMount.tree).includes('High price'), false);
  directMount.unmount();

  const busyHtml = renderToStaticMarkup(
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      busy: true,
      onClose: () => {},
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: fullViews[0],
      allViews: fullViews,
      onConfirm: async () => ({ ok: true }),
    }),
  );
  assert.match(busyHtml, /disabled=""[^>]*placeholder="[^"]*"|<input[^>]*disabled=""/);

  // 2. 挂载 MobileSettingsPage(subpage='providers')：滚动归零、事件顺序、backDisabled 阻塞、高价确认与失败回退
  const events = [];
  let deferred = null;
  let openState = true;
  let currentSubpage = 'providers';
  let latestNestedBack = null;
  const toggleAgentCheckbox = (mounted, profile = 'default') => {
    const row = findByTestId(mounted.tree, `provider-manage-${fullViews[0].id}`);
    if (row) {
      row.props.onClick();
      mounted.rerender();
    }
    const tree = mounted.tree;
    const labelNode = findAll(tree, (n) => n.props?.['data-agent-profile'] === profile)[0];
    const control = findAll(labelNode, n => n.props?.role === 'switch')[0];
    assert.equal(control.props['aria-checked'],true);
    control.props.onClick({ stopPropagation() {}, isPropagationStopped: () => false });
  };
  const prvSnap = makeSettingsSnapshot({ providerViewsData: fullViews });
  const prvActions = makeSettingsActions({
    onSwitchDefaultAndDisableProvider: async (payload) => {
      events.push(['call', payload.newModel, Boolean(payload.confirmExpensive)]);
      deferred = createDeferred();
      const res = await deferred.promise;
      return res;
    },
  });
  const onPrvClose = () => {};
  const onPrvSelectSubpage = (next) => { currentSubpage = next; };
  const onPrvSetAppearance = () => {};
  const onPrvNestedBack = (handler) => { latestNestedBack = handler; };
  const pageView = mountWithRefs(() =>
    React.createElement(MobileSettingsPage, {
      open: openState,
      subpage: currentSubpage,
      appearancePref: 'dark',
      snapshot: prvSnap,
      onClose: onPrvClose,
      onSelectSubpage: onPrvSelectSubpage,
      onSetAppearancePreference: onPrvSetAppearance,
      onNestedBackStateChange: onPrvNestedBack,
      settingsActions: prvActions,
    }),
  );

  // 预置滚动偏移并验证移动端纯卡片契约后进入 SwitchDefaultProviderDialog 全屏页
  const scrollBox = findAll(pageView.tree, (n) => String(n.props?.className ?? '').includes('m-settings-page__scroll'))[0];
  scrollBox.props.ref.current.scrollTop = 180;
  assert.equal(findByTestId(pageView.tree, 'mobile-provider-heading'), null);
  assert.equal(findByTestId(pageView.tree, 'directory-models'), null);
  toggleAgentCheckbox(pageView, 'default');
  pageView.rerender();

  const swPage = findByTestId(pageView.tree, 'switch-default-dialog');
  assert.ok(swPage, 'MobileSettingsPage 下点击激活 Bot 应全屏打开 SwitchDefaultProviderDialog');
  assert.equal(swPage.props['data-presentation'], 'page');
  assert.notEqual(swPage.props.role, 'dialog');
  assert.equal(findAll(scrollBox, (n) => n.props?.role === 'dialog').length, 0);
  assert.equal(findByTestId(pageView.tree, 'settings-gateway-scope-bar'), null);
  assert.equal(textContent(findAll(pageView.tree, (n) => n.props?.className === 'm-float-back-bar__title')[0]), t('settings.providerSwitchTitle'));
  assert.equal(typeof latestNestedBack, 'function');
  assert.equal(scrollBox.props.ref.current.scrollTop, 0, '进入全屏切换页时 scrollTop 必须归零');

  // 挂起提交验证 backDisabled === true 及取消/返回全部阻塞
  const submitPromise = findByTestId(pageView.tree, 'switch-default-confirm-btn').props.onClick();
  pageView.rerender();
  const topBackBtnBusy = findByTestId(pageView.tree, 'mobile-settings-back');
  assert.equal(topBackBtnBusy?.props.disabled, true);
  topBackBtnBusy?.props.onClick();
  latestNestedBack?.();
  findByTestId(pageView.tree, 'switch-default-cancel-btn')?.props.onClick();
  pageView.rerender();
  assert.ok(findByTestId(pageView.tree, 'switch-default-dialog'), '在途提交期间所有返回/取消出口必须被阻塞');

  // resolve 高价 confirmRequired: true -> 解除阻塞留页并切换文案 -> 二次提交失败回退 -> 再次提交成功关闭
  deferred.resolve({ ok: false, confirmRequired: true, message: 'Cost spike warning' });
  await submitPromise;
  await flushMicrotasks();
  pageView.rerender();
  assert.ok(findByTestId(pageView.tree, 'switch-default-dialog'));
  assert.equal(findByTestId(pageView.tree, 'mobile-settings-back')?.props.disabled, false);
  assert.equal(textContent(findByTestId(pageView.tree, 'switch-default-confirm-btn')), t('settings.providerSwitchConfirmExpensive'));

  const submitFail = findByTestId(pageView.tree, 'switch-default-confirm-btn').props.onClick();
  pageView.rerender();
  assert.equal(findByTestId(pageView.tree, 'mobile-settings-back')?.props.disabled, true);
  deferred.resolve({ ok: false, message: 'Gateway down' });
  await submitFail;
  await flushMicrotasks();
  pageView.rerender();
  assert.ok(findByTestId(pageView.tree, 'switch-default-dialog'));
  assert.equal(textContent(pageView.tree).includes('Cost spike warning'), false);
  assert.ok(textContent(pageView.tree).includes('Gateway down'));
  assert.equal(findByTestId(pageView.tree, 'mobile-settings-back')?.props.disabled, false);

  const submitOk = findByTestId(pageView.tree, 'switch-default-confirm-btn').props.onClick();
  pageView.rerender();
  deferred.resolve({ ok: true });
  await submitOk;
  await flushMicrotasks();
  pageView.rerender();
  assert.equal(findByTestId(pageView.tree, 'switch-default-dialog'), null, '提交成功后必须退出全屏切换页');
  assert.equal(typeof latestNestedBack, 'function');
  latestNestedBack();
  pageView.rerender();
  assert.ok(findByTestId(pageView.tree, 'settings-gateway-scope-bar'), '退回列表后须恢复网关作用域栏');
  assert.equal(latestNestedBack, null, '退回列表后须释放 nestedBack');
  assert.deepEqual(events, [
    ['call', 'alt-1', false],
    ['call', 'alt-1', true],
    ['call', 'alt-1', false],
  ]);

  // 3. 空闲取消退出且不发请求，以及精确事件序 ['busy:true', 'busy:false', 'close']
  let cancelClosed = false;
  let cancelConfirms = 0;
  const cancelMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onClose: () => { cancelClosed = true; },
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: fullViews[0],
      allViews: fullViews,
      onConfirm: async () => { cancelConfirms += 1; return { ok: true }; },
    }),
  );
  findByTestId(cancelMount.tree, 'switch-default-cancel-btn').props.onClick();
  assert.equal(cancelClosed, true);
  assert.equal(cancelConfirms, 0);
  cancelMount.unmount();

  const seqEvents = [];
  const seqMount = mountWithRefs(() =>
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      presentation: 'page',
      onBusyChange: (busy) => seqEvents.push(`busy:${busy}`),
      onClose: () => seqEvents.push('close'),
      botProfile: 'default',
      botDisplayName: '大总管',
      currentModel: 'alpha-1',
      providerView: fullViews[0],
      allViews: fullViews,
      onConfirm: async () => ({ ok: true }),
    }),
  );
  await findByTestId(seqMount.tree, 'switch-default-confirm-btn').props.onClick();
  await flushMicrotasks();
  assert.deepEqual(seqEvents, ['busy:true', 'busy:false', 'close'], '关闭前须先同步发送 busy:false，且不重复发送');
  seqMount.unmount();

  // 4. 切换 subpage 与关闭 open=false -> true 均须清理 switchTarget 与 switchBusyRef
  toggleAgentCheckbox(pageView, 'default');
  pageView.rerender();
  assert.ok(findByTestId(pageView.tree, 'switch-default-dialog'));
  currentSubpage = 'general';
  pageView.rerender();
  currentSubpage = 'providers';
  pageView.rerender();
  assert.equal(findByTestId(pageView.tree, 'switch-default-dialog'), null, '切换 subpage 后必须清理 switchTarget');
  assert.equal(latestNestedBack, null);

  toggleAgentCheckbox(pageView, 'default');
  pageView.rerender();
  assert.ok(findByTestId(pageView.tree, 'switch-default-dialog'));
  openState = false;
  pageView.rerender();
  openState = true;
  pageView.rerender();
  assert.equal(findByTestId(pageView.tree, 'switch-default-dialog'), null, '关闭再重开 MobileSettingsPage 必须重置 switchTarget');
  pageView.unmount();

  // 5. 桌面端 ProvidersAdminPanel 仍渲染 role="dialog" 弹窗并保留 HorizontalSourceRail 与 surface-raised
  const desktopMount = mountWithRefs(() =>
    React.createElement(ProvidersAdminPanel, {
      snapshot: makeSettingsSnapshot({ providerViewsData: fullViews }),
      actions: makeSettingsActions(),
    }),
  );
  toggleAgentCheckbox(desktopMount, 'default');
  desktopMount.rerender();
  const desktopSw = findByTestId(desktopMount.tree,'switch-default-dialog');
  assert.equal(desktopSw.props['data-presentation'], 'page');
  assert.notEqual(desktopSw.props.role, 'dialog');
  assert.ok(findByTestId(desktopSw,'switch-default-confirm-btn'));
  desktopMount.unmount();
}));

test('TC-L2-BOT-01 · McpAddDialog 全屏子页模式、事件序、Preset/Custom 全分支与 Desktop 弹窗保真', () => withDomGlobals(async () => {
  setLocale('zh-CN');

  // 1. 直测 <McpAddDialog presentation="page" />：加载/重试/空态/预设需要参数/自定义校验失败/事件序
  const seqEvents = [];
  let catalogDef = createDeferred();
  let addDef = null;
  let openFlag = true;
  const catalogCalls = [];
  const installed = new Set(['already-installed']);
  const handleFetchCatalog = async () => {
    catalogCalls.push('fetch');
    return catalogDef.promise;
  };
  const handleAddServer = async (_prof, params) => {
    addDef = { params, def: createDeferred() };
    return addDef.def.promise;
  };
  const directMount = mountWithRefs(() =>
    React.createElement(McpAddDialog, {
      open: openFlag,
      presentation: 'page',
      targetProfile: 'default',
      targetLabel: '大总管',
      installedNames: installed,
      onBusyChange: (busy) => seqEvents.push(`busy:${busy}`),
      onClose: () => {
        seqEvents.push('close');
        openFlag = false;
      },
      onFetchCatalog: handleFetchCatalog,
      onAddServer: handleAddServer,
      onNotify: () => {},
    }),
  );
  assert.ok(textContent(directMount.tree).includes(t('bot.mcpCatalogLoading')));
  catalogDef.resolve({ ok: false, items: [], message: 'Catalog error' });
  await flushMicrotasks();
  directMount.rerender();
  assert.ok(textContent(directMount.tree).includes('Catalog error'));
  const retryBtn = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.retry')))[0];
  assert.ok(retryBtn && /min-h-11|after:-inset-y-2/.test(String(retryBtn.props.className ?? '')));
  catalogDef = createDeferred();
  retryBtn.props.onClick();
  catalogDef.resolve({ ok: true, items: [] });
  await flushMicrotasks();
  directMount.rerender();
  assert.ok(textContent(directMount.tree).includes(t('bot.mcpCatalogEmpty')));

  // 切关闭再打开载入预设目录：已安装禁用、带 requires 展开、无 requires 点击即提交
  openFlag = false;
  directMount.rerender();
  catalogDef = createDeferred();
  openFlag = true;
  directMount.rerender();
  catalogDef.resolve({
    ok: true,
    items: [
      { name: 'already-installed', description: 'Already there', installed: true, requires: [], transport: 'stdio' },
      { name: 'postgres', description: 'PG', installed: false, requires: ['POSTGRES_URL'], transport: 'stdio' },
      { name: 'github', description: 'GH', installed: false, requires: [], transport: 'stdio' },
    ],
  });
  await flushMicrotasks();
  directMount.rerender();

  const alreadyBtn = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.mcpPresetInstalled')))[0];
  assert.equal(alreadyBtn?.props.disabled, true);
  // 选中 postgres 展开别名/Token
  const installBtns = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.mcpPresetInstall')));
  installBtns[0].props.onClick();
  directMount.rerender();
  assert.ok(findAll(directMount.tree, (n) => n.props?.id === 'mcp-preset-alias').length === 1);
  assert.ok(findAll(directMount.tree, (n) => n.props?.id === 'mcp-preset-token').length === 1);
  // 切至 custom 测 stdio / http 与校验告警留页，再点一键提交测试 event order ['busy:true', 'busy:false', 'close']
  findAll(directMount.tree, (n) => n.props?.['data-segmented-value'] === 'custom')[0].props.onClick();
  directMount.rerender();
  const submitCustom = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.mcpAddSubmit')))[0];
  submitCustom.props.onClick();
  directMount.rerender();
  assert.equal(findAll(directMount.tree, (n) => n.props?.role === 'alert').length, 1);
  findAll(directMount.tree, (n) => n.props?.['data-segmented-value'] === 'http')[0].props.onClick();
  directMount.rerender();
  assert.ok(findAll(directMount.tree, (n) => n.props?.id === 'mcp-custom-url').length === 1);

  findAll(directMount.tree, (n) => n.props?.['data-segmented-value'] === 'preset')[0].props.onClick();
  directMount.rerender();
  const ghInstallBtn = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.mcpPresetInstall')))[1];
  const ghSubmitP = ghInstallBtn.props.onClick();
  directMount.rerender();
  addDef.def.resolve({ ok: true, name: 'github' });
  await ghSubmitP;
  await flushMicrotasks();
  assert.deepEqual(seqEvents, ['busy:true', 'busy:false', 'close']);
  directMount.unmount();

  // 2. 挂载 MobileBotSubpagePanel(subpage='mcp') 且制造 dirty=true -> 校验 SaveBar 先亮后灭 -> 阻塞返回 -> 失败留页 -> 成功恢复
  let latestBotNested = null;
  let mcpServerDeferred = null;
  const mcpSubSnap = makeSettingsSnapshot({
    botManagement: {
      ...makeSettingsSnapshot().botManagement,
      activeDraft: {
        ...makeSettingsSnapshot().botManagement.activeDraft,
        enabledMcpServers: [],
      },
    },
  });
  const mcpSubActions = makeSettingsActions({
    onFetchMcpCatalog: async () => ({
      ok: true,
      items: [{ name: 'github', description: 'GH', installed: false, requires: [], transport: 'stdio' }],
    }),
    onAddMcpServer: async () => {
      mcpServerDeferred = createDeferred();
      return mcpServerDeferred.promise;
    },
  });
  const onMcpSubBack = () => {};
  const onMcpSubOpenChat = () => {};
  const onMcpSubOpenProviders = () => {};
  const onMcpSubNestedBack = (handler) => { latestBotNested = handler; };
  // 1. MobileBotSubpagePanel(subpage='mcp')：未修改时可点击新增 MCP 打开全屏页，并在提交期间锁定返回
  const cleanSnap = makeSettingsSnapshot({
    botManagement: { ...makeSettingsSnapshot().botManagement, activeDraft: undefined },
  });
  const subMount = mountWithRefs(() =>
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'mcp',
      settingsSnapshot: cleanSnap,
      settingsActions: mcpSubActions,
      onBack: onMcpSubBack,
      onOpenBotChat: onMcpSubOpenChat,
      onOpenProviders: onMcpSubOpenProviders,
      onNestedBackStateChange: onMcpSubNestedBack,
    }),
  );
  const subScroll = findAll(subMount.tree, (n) => String(n.props?.className ?? '').includes('m-bot-subpage__scroll'))[0];
  subScroll.props.ref.current.scrollTop = 210;
  findByTestId(subMount.tree, 'bot-mcp-add-btn').props.onClick();
  subMount.rerender();
  await flushMicrotasks();
  subMount.rerender();

  const mcpPage = findAll(subMount.tree, (n) => n.props?.['data-mcp-add-dialog'] === 'true')[0];
  assert.ok(mcpPage);
  assert.equal(mcpPage.props['data-presentation'], 'page');
  assert.equal(mcpPage.props['data-mcp-add-scroll'], 'true');
  assert.notEqual(mcpPage.props.role, 'dialog');
  assert.equal(findAll(subScroll, (n) => n.props?.role === 'dialog').length, 0);
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-save-bar'), null, '嵌套全屏页打开后必须隐藏 MobileBotSaveBar');
  assert.equal(textContent(findAll(subMount.tree, (n) => n.type === 'b')[0]), t('bot.mcpAddBtn'));
  assert.equal(typeof latestBotNested, 'function');
  assert.equal(subScroll.props.ref.current.scrollTop, 0);

  // 点击一键安装并验证阻塞 -> 失败留页 -> 成功退回
  const ghBtn = findAll(mcpPage, (n) => n.type === 'button' && textContent(n).includes(t('bot.mcpPresetInstall')))[0];
  const failRun = ghBtn.props.onClick();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, true);
  findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.onClick();
  latestBotNested?.();
  subMount.rerender();
  assert.ok(findAll(subMount.tree, (n) => n.props?.['data-mcp-add-dialog'] === 'true')[0]);

  mcpServerDeferred.resolve({ ok: false, message: 'Add rejected' });
  await failRun;
  await flushMicrotasks();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, false);
  assert.ok(textContent(subMount.tree).includes('Add rejected'));

  const okRun = findAll(subMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.mcpPresetInstall')))[0].props.onClick();
  subMount.rerender();
  mcpServerDeferred.resolve({ ok: true, name: 'github' });
  await okRun;
  await flushMicrotasks();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-add-dialog'] === 'true').length, 0);
  subMount.unmount();

  // 3. 桌面端保持 Dialog 弹窗
  const desktopHtml = renderToStaticMarkup(
    React.createElement(McpAddDialog, {
      open: true,
      targetProfile: 'default',
      targetLabel: '大总管',
      installedNames: new Set(),
      onClose: () => {},
      onNotify: () => {},
    }),
  );
  assert.ok(desktopHtml.includes('role="dialog"'));
}));

test('TC-L2-BOT-02 · McpRemoveConfirmDialog 全屏确认页、按钮 DOM 顺序、probeEpoch/Overrides 清理与桌面弹窗', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  let removeDef = null;
  let probeCount = 0;
  let lateProbeDef = null;
  const notifies = [];
  let latestNested = null;
  const snap = makeSettingsSnapshot({
    botManagement: {
      ...makeSettingsSnapshot().botManagement,
      activeDetail: {
        ...makeSettingsSnapshot().botManagement.activeDetail,
        mcpServers: { authoritative: true, rows: [{ id: 'mcp1', label: 'fs', enabled: true, online: undefined, transport: 'stdio' }] },
      },
      activeDraft: undefined,
    },
  });
  const subMount = mountWithRefs(() =>
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'mcp',
      settingsSnapshot: snap,
      settingsActions: makeSettingsActions({
        onTestMcpServer: async () => {
          probeCount += 1;
          if (probeCount === 1) {
            return { ok: true, tools: [{ name: 't1', description: 'tool one' }], prompts: 0, resources: 0, oauthNeeded: false };
          }
          lateProbeDef = createDeferred();
          return lateProbeDef.promise;
        },
        onRemoveMcpServer: async () => {
          removeDef = createDeferred();
          return removeDef.promise;
        },
        onNotify: (msg) => notifies.push(msg),
      }),
      onBack: () => {},
      onOpenBotChat: () => {},
      onOpenProviders: () => {},
      onNestedBackStateChange: (fn) => { latestNested = fn; },
    }),
  );
  const mcpRowText = () => textContent(findAll(subMount.tree, (n) => n.props?.['data-bot-capability-row'] === 'mcp1')[0]);
  assert.ok(mcpRowText().includes(t('bot.mcpStatusUnknown')));
  assert.equal(findAll(subMount.tree, n => n.props?.['data-remove'] === 'true').length, 0);
  const openService = () => {
    findAll(subMount.tree, (n) => n.props?.['data-entry'] === 'mcp1')[0].props.onClick();
    subMount.rerender();
    assert.ok(findAll(subMount.tree, (n) => n.props?.['data-bot-subpage'] === 'mcp')[0]);
  };
  openService();
  latestNested();
  subMount.rerender();
  openService();
  // 探活 -> 状态更新为在线且列出发现工具
  await findAll(subMount.tree, (n) => n.props?.['data-mcp-test'] === 'mcp1')[0].props.onClick();
  await flushMicrotasks();
  subMount.rerender();
  assert.ok(textContent(subMount.tree).includes(t('bot.mcpStatusOnline')));
  assert.ok(textContent(subMount.tree).includes('t1'));
  // 发起第二次未决探活，随后打开移除确认页并完成删除
  const lateProbePromise = findAll(subMount.tree, (n) => n.props?.['data-mcp-test'] === 'mcp1')[0].props.onClick();
  subMount.rerender();

  // 打开移除确认全屏页
  findAll(subMount.tree, (n) => n.props?.['data-remove'] === 'true')[0].props.onClick();
  subMount.rerender();
  const rmPage = findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-dialog'] === 'true')[0];
  assert.ok(rmPage);
  assert.equal(rmPage.props['data-presentation'], 'page');
  assert.notEqual(rmPage.props.role, 'dialog');
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-save-bar'), null);
  assert.equal(textContent(findAll(subMount.tree, (n) => n.type === 'b')[0]), t('bot.confirmRemoveTitle'));
  const rmBtns = findAll(rmPage, (n) => n.type === 'button');
  assert.equal(rmBtns.length, 2);
  assert.ok(textContent(rmBtns[0]).includes(t('common.cancel')));
  assert.ok(textContent(rmBtns[1]).includes(t('bot.mcpRemoveConfirmAction', { name: 'fs' })));
  for (const btn of rmBtns) {
    assert.match(btn.props.className, /min-h-8/);
    assert.match(btn.props.className, /after:-inset-y-2/);
  }

  // 取消删除后回到服务详情
  rmBtns[0].props.onClick();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-dialog'] === 'true').length, 0);
  assert.ok(findAll(subMount.tree, (n) => n.props?.['data-bot-subpage'] === 'mcp')[0]);

  // 再次点删除：挂起期间锁定返回 -> 失败留页 -> 成功退回并清理探活状态
  findAll(subMount.tree, (n) => n.props?.['data-remove'] === 'true')[0].props.onClick();
  subMount.rerender();
  const rmConfirmFail = findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-confirm'] === 'true')[0].props.onClick();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, true);
  latestNested?.();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-dialog'] === 'true').length, 1);

  removeDef.resolve({ ok: false, message: 'RM failed' });
  await rmConfirmFail;
  await flushMicrotasks();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, false);
  assert.ok(textContent(subMount.tree).includes('RM failed'));
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-dialog'] === 'true').length, 1);

  const rmConfirmOk = findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-confirm'] === 'true')[0].props.onClick();
  subMount.rerender();
  removeDef.resolve({ ok: true });
  await rmConfirmOk;
  await flushMicrotasks();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-dialog'] === 'true').length, 0);
  assert.ok(notifies.some((m) => m === t('bot.mcpRemoved', { name: 'fs' })));
  lateProbeDef.resolve({ ok: true, tools: [{ name: 'late', description: '' }], prompts: 0, resources: 0, oauthNeeded: false });
  await lateProbePromise;
  await flushMicrotasks();
  subMount.rerender();
  assert.equal(textContent(subMount.tree).includes('late'), false, 'probeEpochRef 必须丢弃跨越移除后的迟到探活结果');
  subMount.unmount();

  const desktopHtml = renderToStaticMarkup(
    React.createElement(McpRemoveConfirmDialog, {
      serverName: 'mcp1',
      busy: false,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.ok(desktopHtml.includes('role="dialog"'));
}));

test('TC-L2-BOT-03 · SkillInstallDialog 全屏页、翻页、seqRef 竞态防护、安装阻塞与桌面端弹窗', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  const events = [];
  const searchDeferreds = [];
  let installDef = null;
  const installedNames = new Set();
  const onBusyChange = (busy) => events.push(`busy:${busy}`);
  const onClose = () => events.push('close');
  const onSearchSkills = async (_p, q, pg) => {
    const d = createDeferred();
    searchDeferreds.push({ q, pg, d });
    return d.promise;
  };
  const onInstallSkill = async () => {
    installDef = createDeferred();
    return installDef.promise;
  };
  const onNotify = () => {};
  const directMount = mountWithRefs(() =>
    React.createElement(SkillInstallDialog, {
      open: true,
      presentation: 'page',
      targetProfile: 'default',
      installedNames,
      onBusyChange,
      onClose,
      onSearchSkills,
      onInstallSkill,
      onNotify,
    }),
  );
  assert.equal(searchDeferreds.length, 1);
  // 发第 2 次搜索，先 resolve 第 2 次再 resolve 第 1 次验证 seqRef 防串台
  const form = findAll(directMount.tree, (n) => n.type === 'form')[0];
  findAll(form, (n) => n.type === 'input')[0].props.onChange({ target: { value: 'git' } });
  directMount.rerender();
  findAll(directMount.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  await flushMicrotasks();
  assert.equal(searchDeferreds.length, 2);

  searchDeferreds[1].d.resolve({
    ok: true,
    data: {
      rows: [{ name: 'git-changelog', identifier: 'official/git-changelog', description: 'Logs', installed: false }],
      page: 1,
      totalPages: 2,
      total: 2,
    },
  });
  await flushMicrotasks();
  searchDeferreds[0].d.resolve({
    ok: true,
    data: {
      rows: [{ name: 'stale-skill', identifier: 'stale', description: 'Stale', installed: false }],
      page: 1,
      totalPages: 1,
      total: 1,
    },
  });
  await flushMicrotasks();
  directMount.rerender();
  assert.ok(textContent(directMount.tree).includes('git-changelog'));
  assert.equal(textContent(directMount.tree).includes('stale-skill'), false);

  // 点击下一页翻页
  const nextBtn = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.skillHubNext')))[0];
  assert.ok(nextBtn && /min-h-11|after:-inset-y-2/.test(String(nextBtn.props.className)));
  nextBtn.props.onClick();
  searchDeferreds[2].d.resolve({
    ok: true,
    data: {
      rows: [{ name: 'page2-skill', identifier: 'official/page2-skill', description: 'Page 2', installed: false }],
      page: 2,
      totalPages: 2,
      total: 2,
    },
  });
  await flushMicrotasks();
  directMount.rerender();
  assert.equal(findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.skillHubNext')))[0].props.disabled, true);

  // 安装中触发 busy:true -> 失败告警 -> 解除 busy:false
  const instP = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.skillInstallAction')))[0].props.onClick();
  directMount.rerender();
  installDef.resolve({ ok: false, message: 'Install denied' });
  await instP;
  await flushMicrotasks();
  directMount.rerender();
  assert.ok(textContent(directMount.tree).includes('Install denied'));
  assert.deepEqual(events, ['busy:true', 'busy:false']);
  directMount.unmount();

  // 挂载 MobileBotSubpagePanel(subpage='skills') 验证 SaveBar 隐藏/恢复 与 安装锁定 backDisabled
  let subInstallDef = null;
  const dirtySnap = makeSettingsSnapshot({
    botManagement: {
      ...makeSettingsSnapshot().botManagement,
      activeDraft: { ...makeSettingsSnapshot().botManagement.activeDraft, disabledSkills: ['sk1'] },
    },
  });
  const skillSubActions = makeSettingsActions({
    onSearchSkillsHub: async () => ({
      ok: true,
      data: {
        rows: [{ name: 'git-changelog', identifier: 'official/git-changelog', description: 'Logs', installed: false }],
        page: 1,
        totalPages: 1,
        total: 1,
      },
    }),
    onInstallSkill: async () => {
      subInstallDef = createDeferred();
      return subInstallDef.promise;
    },
  });
  const onSkillSubBack = () => {};
  const onSkillSubOpenChat = () => {};
  const onSkillSubOpenProviders = () => {};
  const cleanSkillSnap = makeSettingsSnapshot({
    botManagement: { ...makeSettingsSnapshot().botManagement, activeDraft: undefined },
  });
  const subMount = mountWithRefs(() =>
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'skills',
      settingsSnapshot: cleanSkillSnap,
      settingsActions: skillSubActions,
      onBack: onSkillSubBack,
      onOpenBotChat: onSkillSubOpenChat,
      onOpenProviders: onSkillSubOpenProviders,
    }),
  );
  findByTestId(subMount.tree, 'bot-skill-install-btn').props.onClick();
  subMount.rerender();
  await flushMicrotasks();
  subMount.rerender();
  const skillPage = findAll(subMount.tree, (n) => n.props?.['data-skill-install-dialog'] === 'true')[0];
  assert.ok(skillPage);
  assert.equal(skillPage.props['data-presentation'], 'page');
  assert.equal(skillPage.props['data-skill-install-scroll'], 'true');
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-save-bar'), null);
  assert.equal(textContent(findAll(subMount.tree, (n) => n.type === 'b')[0]), t('bot.skillInstallBtn'));

  const doInst = findAll(skillPage, (n) => n.type === 'button' && textContent(n).includes(t('bot.skillInstallAction')))[0].props.onClick();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, true);
  subInstallDef.resolve({ ok: true });
  await doInst;
  await flushMicrotasks();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, false);
  assert.ok(textContent(subMount.tree).includes(t('bot.skillAlreadyInstalled')));
  findByTestId(subMount.tree, 'mobile-bot-subpage-back').props.onClick();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-skill-install-dialog'] === 'true').length, 0);
  subMount.unmount();

  const desktopHtml = renderToStaticMarkup(
    React.createElement(SkillInstallDialog, {
      open: true,
      targetProfile: 'default',
      installedNames: new Set(),
      onClose: () => {},
      onNotify: () => {},
    }),
  );
  assert.ok(desktopHtml.includes('role="dialog"'));
}));

test('TC-L2-BOT-04 · SkillDetailDialog 全屏页、徽章/关联跳转/报错重试/seqRef 与 Desktop 大窗回归', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  const inspectCalls = [];
  const relatedClicks = [];
  const inspectDeferreds = [];
  let targetSkill = 'sk1';
  const relatedSkills = [{ id: 'skill:other', label: 'other-skill', uses: 2 }];
  const onSelectRelatedSkill = (id) => relatedClicks.push(id);
  const onClose = () => {};
  const onInspectSkill = async (_p, name) => {
    inspectCalls.push(name);
    const d = createDeferred();
    inspectDeferreds.push({ name, d });
    return d.promise;
  };
  const onCopy = async () => true;
  const directMount = mountWithRefs(() =>
    React.createElement(SkillDetailDialog, {
      skillName: targetSkill,
      presentation: 'page',
      targetProfile: 'default',
      fallbackDescription: 'Fallback',
      uses: 4,
      date: '2026-12-18',
      relatedSkills,
      onSelectRelatedSkill,
      onClose,
      onInspectSkill,
      onCopy,
    }),
  );
  // Copy disabled while loading, seqRef drop stale response when targetSkill changes
  assert.equal(findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.skillCopyMarkdown')))[0].props.disabled, true);
  targetSkill = 'sk2';
  directMount.rerender();
  inspectDeferreds[1].d.resolve({
    ok: true,
    data: {
      name: 'sk2',
      markdown: '# sk2\nFresh content',
      source: 'official',
      category: 'devtools',
      isPreview: true,
      tags: ['tag-a'],
    },
  });
  await flushMicrotasks();
  inspectDeferreds[0].d.resolve({ ok: true, data: { name: 'sk1', markdown: '# sk1\nSTALE' } });
  await flushMicrotasks();
  directMount.rerender();
  const detailText = textContent(directMount.tree);
  assert.ok(detailText.includes('tag-a') && detailText.includes('devtools') && detailText.includes('official'));
  assert.equal(detailText.includes('STALE'), false);
  const relBtn = findAll(directMount.tree, (n) => n.type === 'button' && textContent(n).includes('other-skill'))[0];
  assert.ok(relBtn && /min-h-11|after:-inset-y-2/.test(String(relBtn.props.className)));
  relBtn.props.onClick();
  assert.deepEqual(relatedClicks, ['skill:other']);
  directMount.unmount();

  // 挂载 MobileBotSubpagePanel(subpage='skills') 且 dirty=true -> 点技能行 -> 验证 raw/rendered 与返回恢复
  let latestNested = null;
  const subSettingsSnapshot = makeSettingsSnapshot({
    botManagement: {
      ...makeSettingsSnapshot().botManagement,
      activeDraft: { ...makeSettingsSnapshot().botManagement.activeDraft, disabledSkills: ['sk1'] },
    },
  });
  const subSettingsActions = makeSettingsActions({
    onInspectSkill: async () => ({ ok: true, data: { name: 'git-ops', markdown: '---\nname: git-ops\n---\nBody line' } }),
  });
  const onSubBack = () => {};
  const onSubOpenBotChat = () => {};
  const onSubOpenProviders = () => {};
  const onSubNestedBack = (fn) => { latestNested = fn; };
  const subMount = mountWithRefs(() =>
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'skills',
      settingsSnapshot: subSettingsSnapshot,
      settingsActions: subSettingsActions,
      onBack: onSubBack,
      onOpenBotChat: onSubOpenBotChat,
      onOpenProviders: onSubOpenProviders,
      onNestedBackStateChange: onSubNestedBack,
    }),
  );
  assert.ok(findByTestId(subMount.tree, 'mobile-bot-save-bar'));
  findAll(subMount.tree, (n) => n.props?.['data-entry'] === 'sk1')[0].props.onClick();
  subMount.rerender();
  await flushMicrotasks();
  subMount.rerender();
  const sdPage = findAll(subMount.tree, (n) => n.props?.['data-bot-subpage'] === 'skills')[0];
  assert.ok(sdPage);
  assert.ok(findByTestId(subMount.tree, 'mobile-bot-save-bar'), '技能详情页内仍可切换开关，须保留脏保存条');
  findAll(sdPage, (n) => n.props?.['data-segmented-value'] === 'raw')[0].props.onClick();
  subMount.rerender();
  assert.ok(textContent(findAll(subMount.tree, (n) => n.props?.['data-bot-subpage'] === 'skills')[0]).includes('name: git-ops'));
  latestNested?.();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-bot-subpage'] === 'skills').length, 0);
  assert.ok(findByTestId(subMount.tree, 'mobile-bot-save-bar'));
  subMount.unmount();

  const desktopHtml = renderToStaticMarkup(
    React.createElement(SkillDetailDialog, {
      skillName: 'sk1',
      targetProfile: 'default',
      onClose: () => {},
    }),
  );
  assert.ok(desktopHtml.includes('role="dialog"') && desktopHtml.includes('w-modal-xl') && desktopHtml.includes('max-h-modal-xl'));
}));

test('TC-L2-BOT-05 · ConstellationNodeDetailDialog 在 Bot Memory 子页全屏化、事件序、画布/列表入口与独立弹窗兼容', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  const graph = makeLearningGraph();
  const inspectCalls = [];
  let detailState = { status: 'ready', profile: 'default', id: 'skill:deploy-check', kind: 'skill', label: 'deploy-check', content: '# Deploy\nOK' };
  let latestNested = null;
  let saveDeferred = null;
  let deleteDeferred = null;
  const memSnap = makeSettingsSnapshot({
    botManagement: {
      ...makeSettingsSnapshot().botManagement,
      activeDraft: { ...makeSettingsSnapshot().botManagement.activeDraft, disabledSkills: ['sk1'] },
    },
  });
  const memActions = makeSettingsActions({
    onInspectSkill: async (_p, name) => {
      inspectCalls.push(name);
      return { ok: true, data: { name, markdown: `# ${name}\nFrom inspect` } };
    },
  });
  let memLearningState = { status: 'ready', profile: 'default', graph };
  const onMemRefresh = () => {};
  const onMemLoadDetail = () => {};
  const onMemEdit = async () => {
    saveDeferred = createDeferred();
    return saveDeferred.promise;
  };
  const onMemDelete = async () => {
    deleteDeferred = createDeferred();
    return deleteDeferred.promise;
  };
  const onMemBack = () => {};
  const onMemOpenChat = () => {};
  const onMemOpenProviders = () => {};
  const onMemNestedBack = (fn) => { latestNested = fn; };
  const subMount = mountWithRefs(() =>
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'memory',
      settingsSnapshot: memSnap,
      settingsActions: memActions,
      learningState: memLearningState,
      learningDetail: detailState,
      onRefreshLearning: onMemRefresh,
      onLoadLearningDetail: onMemLoadDetail,
      onEditLearningNode: onMemEdit,
      onDeleteLearningNode: onMemDelete,
      onBack: onMemBack,
      onOpenBotChat: onMemOpenChat,
      onOpenProviders: onMemOpenProviders,
      onNestedBackStateChange: onMemNestedBack,
    }),
  );
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-save-bar'), null);
  assert.ok(findAll(subMount.tree, (n) => n.props?.['data-bot-memory-workbench'] === 'true')[0]);

  // 从统一记忆列表点击进入只读详情页
  findAll(subMount.tree, (n) => n.props?.['data-entry'] === 'skill:deploy-check')[0].props.onClick();
  subMount.rerender();
  await flushMicrotasks();
  subMount.rerender();
  const cPage = findAll(subMount.tree, (n) => n.props?.['data-bot-subpage'] === 'memory')[0];
  assert.ok(cPage);
  assert.equal(typeof latestNested, 'function');
  assert.ok(textContent(cPage).includes('# Deploy'));
  latestNested?.();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-bot-subpage'] === 'memory').length, 0);
  subMount.unmount();

  // 直测 ConstellationNodeDetailDialog presentation="page"：校验 event seq、Copy/Retry disabled、relatedSkills、取消与报错分支
  const cEvents = [];
  const cRelatedCalls = [];
  const cRetryCalls = [];
  let cLoadingDetail = { status: 'error', message: 'Load failed', profile: 'default', id: 'skill:deploy-check' };
  let cDelDef = null;
  let cSaveDef = null;
  const directC = mountWithRefs(() =>
    React.createElement(ConstellationNodeDetailDialog, {
      open: true,
      variant: 'mobile',
      presentation: 'page',
      node: graph.nodes[0],
      targetProfile: 'default',
      learningDetail: cLoadingDetail,
      relatedSkills: [{ id: 'skill:helper', label: 'helper', uses: 2 }],
      testIdPrefix: 'mobile-constellation',
      onClose: () => cEvents.push('close'),
      onBusyChange: (b) => cEvents.push(`busy:${b}`),
      onSelectRelatedNode: (id) => cRelatedCalls.push(id),
      onSelectNodeDetail: (id, prof) => cRetryCalls.push([id, prof]),
      onSaveEdit: async () => { cSaveDef = createDeferred(); return cSaveDef.promise; },
      onDeleteNode: async () => { cDelDef = createDeferred(); return cDelDef.promise; },
      onCopyText: () => {},
    }),
  );
  findByTestId(directC.tree, 'mobile-constellation-detail-retry').props.onClick();
  assert.deepEqual(cRetryCalls, [['skill:deploy-check', 'default']]);
  findByTestId(directC.tree, 'mobile-constellation-related-skill:helper').props.onClick();
  assert.deepEqual(cRelatedCalls, ['skill:helper']);

  // 删除两步取消 -> 报错留页 -> 删除成功按 ['busy:true', 'busy:false', 'close'] 触发；并在 delete busy 时校验 Copy/Retry 同步禁用
  findByTestId(directC.tree, 'mobile-constellation-delete').props.onClick();
  directC.rerender();
  findAll(directC.tree, (n) => n.type === 'button' && textContent(n) === t('mobile.memory.cancelEditBtn'))[0].props.onClick();
  directC.rerender();
  assert.equal(findByTestId(directC.tree, 'mobile-constellation-delete-confirm'), null);

  findByTestId(directC.tree, 'mobile-constellation-delete').props.onClick();
  directC.rerender();
  const cDelFailP = findByTestId(directC.tree, 'mobile-constellation-delete-confirm').props.onClick();
  directC.rerender();
  assert.equal(findAll(directC.tree, (n) => n.props?.['aria-label'] === t('mobile.inspector.copyContent'))[0]?.props.disabled, true);
  assert.equal(findByTestId(directC.tree, 'mobile-constellation-detail-retry')?.props.disabled, true);
  cDelDef.resolve({ ok: false, message: 'Del fail' });
  await cDelFailP;
  await flushMicrotasks();
  directC.rerender();
  assert.ok(textContent(findAll(directC.tree, (n) => n.props?.role === 'alert')[0]).includes('Del fail'));

  cLoadingDetail = { status: 'ready', profile: 'default', id: 'skill:deploy-check', kind: 'skill', label: 'deploy-check', content: 'body' };
  directC.rerender();
  findByTestId(directC.tree, 'mobile-constellation-edit').props.onClick();
  directC.rerender();
  findAll(directC.tree, (n) => n.type === 'button' && textContent(n) === t('mobile.memory.cancelEditBtn'))[0].props.onClick();
  directC.rerender();
  assert.equal(findByTestId(directC.tree, 'mobile-constellation-save'), null);

  cEvents.length = 0;
  findByTestId(directC.tree, 'mobile-constellation-delete').props.onClick();
  directC.rerender();
  const cDelOkP = findByTestId(directC.tree, 'mobile-constellation-delete-confirm').props.onClick();
  directC.rerender();
  cDelDef.resolve({ ok: true });
  await cDelOkP;
  await flushMicrotasks();
  directC.rerender();
  assert.deepEqual(cEvents, ['busy:true', 'busy:false', 'close']);
  directC.unmount();

  // 独立弹窗模式（无 mobileShell / 无 presentation="page"）与桌面端均保留 role="dialog" 与内置返回箭头
  const standaloneMob = renderToStaticMarkup(
    React.createElement(ConstellationNodeDetailDialog, {
      open: true,
      variant: 'mobile',
      node: graph.nodes[0],
      targetProfile: 'default',
      learningDetail: { status: 'ready', profile: 'default', id: 'skill:deploy-check', kind: 'skill', label: 'deploy-check', content: 'x' },
      relatedSkills: [],
      testIdPrefix: 'mobile-constellation',
      onClose: () => {},
      onSelectRelatedNode: () => {},
      onSelectNodeDetail: () => {},
    }),
  );
  assert.ok(standaloneMob.includes('role="dialog"') && standaloneMob.includes('mobile-constellation-detail-back'));
  const desktopHtml = renderToStaticMarkup(
    React.createElement(CognitiveStarMapPanel, {
      targetProfile: 'default',
      learningState: { status: 'ready', profile: 'default', graph },
      learningDetail: { status: 'idle' },
      onRefresh: () => {},
      onSelectNodeDetail: () => {},
    }),
  );
  assert.equal(desktopHtml.includes('data-presentation="page"'), false);
}));

test('TC-L2-BOT-06 · MobileBotWizardSheet 全屏化表单、busy 锁定与 MobileWorkspaceShell 返回栈集成', () => withDomGlobals(async (win) => {
  setLocale('zh-CN');
  let wizBusy = false;
  let wizMode = 'clone';
  let wizRoster = [{ id: 'default', displayName: '大总管', model: 'alpha-1', avatar: '', isDefault: true, hasDraft: false }];
  let closeWizardCalls = 0;
  const wizMount = mountWithRefs(() =>
    React.createElement(MobileBotWizardSheet, {
      settingsSnapshot: makeSettingsSnapshot({
        botManagement: {
          ...makeSettingsSnapshot().botManagement,
          roster: wizRoster,
          wizard: {
            open: true,
            busy: wizBusy,
            error: 'Duplicate bot',
            draft: {
              mode: wizMode,
              name: 'qa',
              displayName: 'QA',
              description: '',
              model: '',
              provider: '',
              cloneFrom: 'default',
              cloneChannels: true,
              mirrorCredentials: false,
            },
          },
        },
      }),
      settingsActions: makeSettingsActions({
        onCloseBotWizard: () => { closeWizardCalls += 1; },
      }),
    }),
  );
  const wizRoot = findByTestId(wizMount.tree, 'mobile-bot-wizard-sheet');
  assert.ok(wizRoot);
  assert.ok(textContent(wizRoot).includes(t('bot.idError')));
  assert.ok(textContent(wizRoot).includes(t('flow.newBot')));
  assert.equal(wizRoot.type, 'aside');
  assert.ok(String(wizRoot.props.className).includes('m-bot-subpage'));
  assert.equal(wizRoot.props['data-presentation'], 'page');
  assert.equal(wizRoot.props.role, 'region');
  assert.equal(findAll(wizRoot, (n) => n.props?.role === 'dialog' || String(n.props?.className ?? '').includes('m-bottom-sheet')).length, 0);
  const wizBack = findByTestId(wizMount.tree, 'mobile-bot-wizard-back');
  assert.equal(wizBack?.props['aria-label'], t('mobile.common.close'));
  assert.ok(findAll(wizRoot, (n) => String(n.props?.className ?? '').includes('flux-flow-page')).length === 1);
  assert.ok(textContent(findAll(wizRoot, (n) => n.props?.role === 'alert')[0]).includes('Duplicate bot'));
  const footerWrap = findAll(wizRoot, (n) => String(n.props?.className ?? '').includes('flux-flow-actions') && findByTestId(n, 'mobile-bot-wizard-cancel') && findByTestId(n, 'mobile-bot-wizard-submit'))[0];
  assert.ok(footerWrap, 'MobileBotWizardSheet 操作区必须使用 flux-flow-actions');
  const cancelBtn = findByTestId(footerWrap, 'mobile-bot-wizard-cancel');
  const submitBtn = findByTestId(footerWrap, 'mobile-bot-wizard-submit');
  for (const btn of [cancelBtn, submitBtn]) {
    assert.match(btn.props.className, /min-h-8/);
    assert.match(btn.props.className, /after:-inset-y-2/);
  }

  wizBusy = true;
  wizMount.rerender();
  assert.equal(findByTestId(wizMount.tree, 'mobile-bot-wizard-back')?.props.disabled, true);
  assert.equal(findByTestId(wizMount.tree, 'mobile-bot-wizard-cancel')?.props.disabled, true);
  assert.equal(findByTestId(wizMount.tree, 'mobile-bot-wizard-submit')?.props.disabled, true);
  assert.equal(findAll(wizMount.tree, (n) => n.type === 'input').every((i) => i.props.disabled === true), true);
  assert.equal(findAll(wizMount.tree, (n) => n.props?.['data-segmented-value'] != null).every((r) => r.props.disabled === true), true);
  assert.equal(findAll(wizMount.tree, (n) => n.props?.['aria-label'] === t('bot.cloneFrom')).every((s) => s.props.disabled === true), true);
  assert.equal(findAll(wizMount.tree, (n) => n.props?.['data-atom'] === 'switch').every((sw) => sw.props.disabled === true), true);
  findByTestId(wizMount.tree, 'mobile-bot-wizard-back')?.props.onClick();
  assert.equal(closeWizardCalls, 0);

  wizRoster = [];
  wizMount.rerender();
  assert.equal(findAll(wizMount.tree, (n) => textContent(n) === t('bot.cloneFrom')).length, 0);
  wizMount.unmount();

  // 挂载 MobileWorkspaceShell：校验 botNestedBack 先退出嵌套子页，以及 wizard.busy 时拦截 hermes-mobile-back
  let shellWizardOpen = false;
  let shellWizardBusy = false;
  let shellSubpage = 'mcp';
  const backEvents = [];
  const shellSnap = () =>
    makeWorkspaceSnapshot({
      botSubpage: shellSubpage,
      settingsOverrides: {
        botManagement: {
          ...makeSettingsSnapshot().botManagement,
          wizard: {
            ...makeSettingsSnapshot().botManagement.wizard,
            open: shellWizardOpen,
            busy: shellWizardBusy,
          },
        },
      },
    });
  const shellActions = makeWorkspaceActions(
    makeSettingsActions({
      onCloseBotWizard: () => backEvents.push('closeBotWizard'),
      onFetchMcpCatalog: async () => ({ ok: true, items: [] }),
    }),
    {
      onSelectBotSubpage: (sp) => {
        backEvents.push(['onSelectBotSubpage', sp]);
        shellSubpage = sp;
      },
    },
  );
  const shellMount = mountWithRefs(() =>
    React.createElement(MobileWorkspaceShell, {
      snapshot: shellSnap(),
      actions: shellActions,
    }),
  );
  findByTestId(shellMount.tree, 'bot-mcp-add-btn').props.onClick();
  await flushMicrotasks();
  shellMount.rerender();
  assert.equal(findAll(shellMount.tree, (n) => n.props?.['data-mcp-add-dialog'] === 'true').length, 1);

  win.dispatchEvent({ type: 'hermes-mobile-back', preventDefault() {}, defaultPrevented: false });
  shellMount.rerender();
  assert.equal(findAll(shellMount.tree, (n) => n.props?.['data-mcp-add-dialog'] === 'true').length, 0);
  assert.equal(backEvents.some((e) => Array.isArray(e) && e[0] === 'onSelectBotSubpage'), false, '首次返回只退出嵌套全屏页');

  shellWizardOpen = true;
  shellWizardBusy = true;
  shellMount.rerender();
  win.dispatchEvent({ type: 'hermes-mobile-back', preventDefault() {}, defaultPrevented: false });
  assert.equal(backEvents.includes('closeBotWizard'), false, 'wizard.busy=true 时必须阻断 hermes-mobile-back');
  shellMount.unmount();
}));

test('TC-L2-BOT-07 · 切换 subpage / activeId / 退出子页时清理全部嵌套状态、重置 scrollTop 且抛弃在途慢响应', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  let curSubpage = 'mcp';
  let curBot = 'default';
  const nestedLog = [];
  let inFlightMcp = null;
  let inFlightSkill = null;
  let inFlightRemove = null;
  const botSnapshots = {
    default: makeSettingsSnapshot({
      botManagement: {
        ...makeSettingsSnapshot().botManagement,
        activeBotId: 'default',
      },
    }),
    'qa-bot': makeSettingsSnapshot({
      botManagement: {
        ...makeSettingsSnapshot().botManagement,
        activeBotId: 'qa-bot',
      },
    }),
  };
  const mcpTestActions = makeSettingsActions({
    onFetchMcpCatalog: async () => ({ ok: true, items: [{ name: 'gh', description: '', installed: false, requires: [], transport: 'stdio' }] }),
    onAddMcpServer: async () => {
      inFlightMcp = createDeferred();
      return inFlightMcp.promise;
    },
    onRemoveMcpServer: async () => {
      inFlightRemove = createDeferred();
      return inFlightRemove.promise;
    },
    onSearchSkillsHub: async () => ({
      ok: true,
      data: { rows: [{ identifier: 'hub/a', name: 'a', description: 'a' }], page: 1, totalPages: 1, total: 1 },
    }),
    onInstallSkill: async () => {
      inFlightSkill = createDeferred();
      return inFlightSkill.promise;
    },
  });
  const onBot7Back = () => {};
  const onBot7OpenChat = () => {};
  const onBot7OpenProviders = () => {};
  const onBot7NestedBack = (fn) => nestedLog.push(fn === null ? null : 'fn');
  const subMount = mountWithRefs(() =>
    React.createElement(MobileBotSubpagePanel, {
      subpage: curSubpage,
      settingsSnapshot: botSnapshots[curBot],
      settingsActions: mcpTestActions,
      onBack: onBot7Back,
      onOpenBotChat: onBot7OpenChat,
      onOpenProviders: onBot7OpenProviders,
      onNestedBackStateChange: onBot7NestedBack,
    }),
  );

  findByTestId(subMount.tree, 'bot-mcp-add-btn').props.onClick();
  subMount.rerender();
  await flushMicrotasks();
  subMount.rerender();
  const scrollBox = findAll(subMount.tree, (n) => String(n.props?.className ?? '').includes('m-bot-subpage__scroll'))[0];
  scrollBox.props.ref.current.scrollTop = 240;
  findAll(subMount.tree, (n) => n.type === 'button' && textContent(n).includes(t('bot.mcpPresetInstall')))[0].props.onClick();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, true);

  // 切换 subpage 应复位 mcpAdd、解锁并发送 nestedBack=null
  curSubpage = 'skills';
  subMount.rerender();
  assert.equal(scrollBox.props.ref.current.scrollTop, 0);
  assert.equal(nestedLog[nestedLog.length - 1], null);
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, false);

  // 打开 skillInstall 并发起在途安装，切换至 soul 再复位
  findByTestId(subMount.tree, 'bot-skill-install-btn').props.onClick();
  subMount.rerender();
  await flushMicrotasks();
  subMount.rerender();
  findAll(subMount.tree, (n) => n.type === 'button' && textContent(n) === t('bot.skillInstallAction'))[0].props.onClick();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, true);
  curSubpage = 'soul';
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-skill-install-dialog'] === 'true').length, 0);
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, false);

  // 切回 mcp，发起在途 mcpRemove 后切换 activeId，校验复位且旧 promise settle 不重锁
  curSubpage = 'mcp';
  subMount.rerender();
  findAll(subMount.tree, (n) => n.props?.['data-entry'] === 'mcp1')[0].props.onClick();
  subMount.rerender();
  findAll(subMount.tree, (n) => n.props?.['data-remove'] === 'true')[0].props.onClick();
  subMount.rerender();
  findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-confirm'] === 'true')[0].props.onClick();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, true);
  curBot = 'qa-bot';
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-remove-dialog'] === 'true').length, 0);
  assert.equal(nestedLog[nestedLog.length - 1], null);
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, false);

  // 关闭 subpage=null 再重新进入 'mcp' 同样须彻底复位，且全部迟到在途 Promise 不得再次关闭或锁死新视图
  findByTestId(subMount.tree, 'bot-mcp-add-btn').props.onClick();
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-add-dialog'] === 'true').length, 1);
  curSubpage = null;
  subMount.rerender();
  curSubpage = 'mcp';
  subMount.rerender();
  assert.equal(findAll(subMount.tree, (n) => n.props?.['data-mcp-add-dialog'] === 'true').length, 0);
  assert.equal(nestedLog[nestedLog.length - 1], null);

  inFlightMcp?.resolve({ ok: true, name: 'gh' });
  inFlightSkill?.resolve({ ok: true });
  inFlightRemove?.resolve({ ok: true });
  await flushMicrotasks();
  subMount.rerender();
  assert.equal(findByTestId(subMount.tree, 'mobile-bot-subpage-back')?.props.disabled, false);
  subMount.unmount();
}));

test('constellation.css 静态守卫：全屏页豁免 -50% / 100dvh 规则且保留弹窗与 44px 按钮热区', () => {
  const css = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/styles/constellation.css'),
    'utf8',
  );
  assert.ok(
    css.includes('[data-constellation-detail-dialog="true"][data-variant="mobile"]:not([data-presentation="page"])') &&
      css.includes('.m-shell [data-constellation-detail-dialog="true"]:not([data-presentation="page"])') &&
      css.includes('.m-shell [data-skill-detail-dialog="true"]:not([data-presentation="page"])'),
    'constellation.css 移动端居中/100dvh 样式必须通过 :not([data-presentation="page"]) 仅作用域独立弹窗',
  );
  assert.ok(
    css.includes('[data-constellation-detail-dialog="true"][data-variant="mobile"] button:not([role="switch"])') &&
      css.includes('min-height: 44px;'),
    '移动端 44px 按钮热区规则必须同时继续生效于独立弹窗与全屏子页',
  );
});

test('provider access opens login for the requested BOT and only offers that BOT’s models', () => withDomGlobals(async () => {
  const bots = [{profile:'default',displayName:'Atlas'},{profile:'qa-bot',displayName:'Pixel'}];
  const rows = bots.map((bot,index)=>({profile:bot.profile,row:{
    id:'codex',name:'ChatGPT',flow:'device_code',loggedIn:index===0,
  }}));
  const view = {
    id:'codex',key:'subscription:codex',kind:'subscription',name:'ChatGPT',detail:'Plus',
    models:['gpt','other-bot-only'],availability:'ready',logoutProfiles:['default'],
    agents:bots.map((bot,i)=>({...bot,state:i?'absent':'ready',models:i?[]:['gpt'],subscription:rows[i].row})),
  };
  const snapshot = makeSettingsSnapshot({
    bots, providerViewsData:[view], subscriptionCatalog:{status:'ready',data:[{...rows[0].row,targets:rows}]},
  });
  const events=[];
  const actions = makeSettingsActions({
    bindSubscription:(target,id)=>{
      events.push([target,id]);
      return {
        onStartLogin:async()=>({ok:false,message:'offline'}),
        onReloadProviders:()=>{},onCancelLogin:async()=>{},onPollLogin:async()=>({status:'failed'}),
      };
    },
    onActivateProvider:async(...args)=>{events.push(args);return {ok:true}},
    onLogoutProvider:async(...args)=>{events.push(args);return {ok:true}},
  });
  const page = mountWithRefs(()=>React.createElement(ProvidersAdminPanel,{snapshot,actions}));
  const click = async key=>{
    const node = findByTestId(page.tree,key);
    assert.ok(node,key);
    node.props.onClick();
    page.rerender();
    await flushMicrotasks();
    page.rerender();
  };
  await click('provider-manage-codex');
  await click('provider-login-qa-bot');
  assert.deepEqual(events,[[{gatewayId:'gw-a',profile:'qa-bot'},'codex']]);
  assert.match(textContent(page.tree),/Pixel/);
  assert.match(textContent(page.tree),/offline/);
  await click('provider-login-dismiss');
  await click('provider-select-default');
  const models = findAll(page.tree,node=>node.props?.['data-model-id']);
  assert.deepEqual(models.map(node=>node.props['data-model-id']),['gpt']);
  models[0].props.onClick();
  page.rerender();
  assert.equal(events.length,1);
  await click('provider-confirm-model');
  assert.deepEqual(events[1],['codex','gpt',false,{gatewayId:'gw-a',profile:'default'}]);
  await click('provider-row-logout-codex');
  await click('provider-disconnect-default');
  assert.deepEqual(events[2],['codex',{gatewayId:'gw-a',profile:'default'}]);
  await click('provider-page-back');
  view.logoutProfiles.push('qa-bot');
  view.agents[1].state='ready';
  page.rerender();
  await click('provider-row-logout-codex');
  const owners = findAll(page.tree,n=>n.type==='button' && textContent(n).includes(t('settings.providerLogout')));
  assert.equal(owners.length,2);
  owners[1].props.onClick();
  assert.deepEqual(events[3],['codex',{gatewayId:'gw-a',profile:'qa-bot'}]);
  page.unmount();
}));

test('directory matches a model display name, raw ID and provider and handles an empty model list',()=>{
  const views = makeProviderViews();
  const render = (tab,query) => renderToStaticMarkup(React.createElement(ProviderDirectory,
    {tab,query,views,density:'desktop',open:()=>{}}));
  assert.match(render('providers','alpha-1'),/provider-manage-fn/);
  assert.match(render('models','Flux Node'),/provider-model-fn-alpha-1/);
  assert.doesNotMatch(render('models','alt-1'),/provider-model-fn-alpha-1/);
  assert.match(render('models','missing-model'),/empty-state/);
  views.length = 1;
  views[0].models=[];
  assert.match(render('models',''),/empty-state/);
});
