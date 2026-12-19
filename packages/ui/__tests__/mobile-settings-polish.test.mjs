import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_CONVERSATION_ORG_PREFS,
  resolveConversationOrgPrefs,
  loadConversationOrgPrefs,
  saveConversationOrgPrefs,
  setLocale,
  GeneralSettingsPanel,
  GatewaySettingsPanel,
  GatewaySwitcher,
  GatewayScopeGuard,
  MobileSettingsPage,
  MobileHomeScreen,
  MobileNewChatSheet,
  buildMobileHomeModel,
  Switch,
} from '../dist/index.js';
import { EntityGatewayBadgePill } from '../dist/components-react/RailEntityRow.js';
import { SettingRow } from '../dist/components-react/settings/SettingRow.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';

test('ConversationOrgPrefs.showGatewayBadge 默认关闭并支持持久化往返', () => {
  assert.equal(DEFAULT_CONVERSATION_ORG_PREFS.showGatewayBadge, false);
  assert.equal(resolveConversationOrgPrefs(null).showGatewayBadge, false);
  assert.equal(resolveConversationOrgPrefs({ showGatewayBadge: 'yes' }).showGatewayBadge, false);
  assert.equal(resolveConversationOrgPrefs({ showGatewayBadge: true }).showGatewayBadge, true);

  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  saveConversationOrgPrefs({ ...DEFAULT_CONVERSATION_ORG_PREFS, showGatewayBadge: true }, storage);
  assert.equal(loadConversationOrgPrefs(storage).showGatewayBadge, true);
});

test('EntityGatewayBadgePill Scheme A 渲染彩点与干净网关名称（无 @）', () => {
  const onlineHtml = renderToStaticMarkup(
    React.createElement(EntityGatewayBadgePill, { badge: { label: 'Prod-SG' } }),
  );
  assert.ok(onlineHtml.includes('data-gateway-badge="Prod-SG"'));
  assert.equal(onlineHtml.includes('@Prod-SG'), false);
  assert.ok(onlineHtml.includes('width:6px;height:6px'));

  const offlineHtml = renderToStaticMarkup(
    React.createElement(EntityGatewayBadgePill, { badge: { label: 'Lab-GPU', offline: true } }),
  );
  assert.ok(offlineHtml.includes('data-gateway-badge="Lab-GPU"'));
  assert.equal(offlineHtml.includes('@Lab-GPU'), false);
  assert.ok(offlineHtml.includes('lucide-wifi-off'));
});

test('GeneralSettingsPanel 与 MobileSettingsPage 均暴露工作台展示开关', () => {
  setLocale('zh-CN');
  const desktopChanges = [];
  const desktopDriver = createHookDriver({}, { shallowComponents: [Switch] });
  const desktopMount = desktopDriver.mount(() =>
    React.createElement(GeneralSettingsPanel, {
      snapshot: {
        locale: 'zh',
        presenceLayout: 'stage',
        followUpMode: 'steer',
        orgPrefs: { ...DEFAULT_CONVERSATION_ORG_PREFS },
      },
      actions: {
        onLocaleChange: () => {},
        onPresenceLayoutChange: () => {},
        onConversationOrgPrefsChange: (patch) => desktopChanges.push(patch),
      },
    }),
  );
  const desktopSwitches = findAll(desktopMount.tree, (n) => n.type === Switch);
  assert.equal(desktopSwitches.length, 4);
  desktopSwitches[2].props.onCheckedChange(true);
  desktopSwitches[3].props.onCheckedChange(false);
  assert.deepEqual(desktopChanges, [{ showGatewayBadge: true }, { showRowSubtitle: false }]);
  desktopMount.unmount();

  // GeneralSettingsPanel SettingRow#show-row-subtitle onLabelActivate 双向翻转切换
  for (const initialSubtitle of [false, true]) {
    const labelChanges = [];
    const labelDriver = createHookDriver({}, { shallowComponents: [Switch, SettingRow] });
    const labelMount = labelDriver.mount(() =>
      React.createElement(GeneralSettingsPanel, {
        snapshot: {
          locale: 'zh',
          presenceLayout: 'stage',
          followUpMode: 'steer',
          orgPrefs: { ...DEFAULT_CONVERSATION_ORG_PREFS, showRowSubtitle: initialSubtitle },
        },
        actions: {
          onLocaleChange: () => {},
          onPresenceLayoutChange: () => {},
          onConversationOrgPrefsChange: (patch) => labelChanges.push(patch),
        },
      }),
    );
    const subtitleRow = findAll(labelMount.tree, (n) => n.props?.anchorId === 'show-row-subtitle')[0];
    assert.ok(subtitleRow?.props?.onLabelActivate, 'show-row-subtitle 行必须提供 onLabelActivate');
    subtitleRow.props.onLabelActivate();
    assert.deepEqual(labelChanges, [{ showRowSubtitle: !initialSubtitle }]);
    labelMount.unmount();
  }

  const mobileChanges = [];
  const mobileDriver = createHookDriver({}, { shallowComponents: [Switch] });
  const mobileMount = mobileDriver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'general',
      snapshot: {
        locale: 'zh',
        platform: 'android',
        appVersion: '0.1.0',
        gateway: { status: 'connected', url: 'https://gw.example', latencyMs: 12 },
        providerViews: { status: 'ready', data: [] },
        fontPrefs: { uiFont: 'system', codeFont: 'system', sizeScale: 'default' },
        activityVariant: 'surf-ribbon',
        orgPrefs: { ...DEFAULT_CONVERSATION_ORG_PREFS },
      },
      appearancePref: 'dark',
      gatewayForm: {
        draft: { url: '', username: '', password: '', profileName: 'default' },
        onDraftChange: () => {},
        testedDraft: null,
        onTested: () => {},
      },
      settingsActions: {
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
      },
      onSetConversationOrgPrefs: (patch) => mobileChanges.push(patch),
      onSetAppearancePreference: () => {},
      onSelectSubpage: () => {},
      onClose: () => {},
    }),
  );
  const mobileSwitch = findByTestId(mobileMount.tree, 'mobile-org-show-gateway-badge-switch');
  assert.ok(mobileSwitch);
  assert.equal(mobileSwitch.props.checked, false);
  assert.equal(mobileSwitch.props.density, 'mobile');
  mobileSwitch.props.onCheckedChange(true);
  const mobileSubtitleSwitch = findByTestId(mobileMount.tree, 'mobile-org-show-row-subtitle-switch');
  assert.ok(mobileSubtitleSwitch);
  assert.equal(mobileSubtitleSwitch.props.checked, true);
  assert.equal(mobileSubtitleSwitch.props.density, 'mobile');
  mobileSubtitleSwitch.props.onCheckedChange(false);
  assert.deepEqual(mobileChanges, [{ showGatewayBadge: true }, { showRowSubtitle: false }]);
  mobileMount.unmount();
});

test('GatewaySwitcher + GatewayScopeGuard 紧凑单行渲染与 GatewaySettingsPanel 克制轮廓添加按钮', () => {
  setLocale('zh-CN');
  const gateways = [
    { id: 'gw-1', name: 'Gateway-A', url: 'https://a.example', enabled: true, status: 'connected', isDefault: true },
    { id: 'gw-2', name: 'Gateway-B', url: 'https://b.example', enabled: true, status: 'offline', isDefault: false },
  ];
  const scopeHtml = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(GatewaySwitcher, {
        gateways,
        selectedGatewayId: 'gw-1',
        variant: 'bar',
        selectClassName: 'max-w-56',
        onSelectGateway: () => {},
      }),
      React.createElement(
        GatewayScopeGuard,
        {
          gateways,
          selectedGatewayId: 'gw-1',
          onOpenGatewaySettings: () => {},
        },
        React.createElement('div', null, 'body'),
      ),
    ),
  );
  assert.ok(scopeHtml.includes('m-settings-scope-bar'));
  assert.ok(scopeHtml.includes('Gateway-A'));

  const gwHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: {
        locale: 'zh',
        gateways: [
          { id: 'gw-1', name: 'Gateway-A', url: 'https://a.example', enabled: true, status: 'connected', isDefault: true },
        ],
      },
      actions: {
        onAddGateway: async () => ({ ok: true }),
      },
      gateway: {
        draft: { url: '', username: '', password: '', profileName: 'default' },
        onDraftChange: () => {},
        testedDraft: null,
        onTested: () => {},
      },
    }),
  );
  assert.ok(gwHtml.includes('data-testid="gateway-add-btn"'));
  assert.ok(gwHtml.includes('data-variant="outline"'));

  const aboutHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'about',
      snapshot: {
        locale: 'zh',
        platform: 'android',
        appVersion: '0.1.0',
        gateway: { status: 'connected', url: 'https://gw.example', latencyMs: 12 },
        providerViews: { status: 'ready', data: [] },
        fontPrefs: { uiFont: 'system', codeFont: 'system', sizeScale: 'default' },
        activityVariant: 'surf-ribbon',
      },
      appearancePref: 'dark',
      gatewayForm: {
        draft: { url: '', username: '', password: '', profileName: 'default' },
        onDraftChange: () => {},
        testedDraft: null,
        onTested: () => {},
      },
      settingsActions: {
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
      },
      onSetAppearancePreference: () => {},
      onSelectSubpage: () => {},
      onClose: () => {},
    }),
  );
  assert.equal(aboutHtml.includes('data-testid="settings-update-panel"'), false);
});

test('MobileHomeScreen 默认单行模式隐藏列表副标题并用 32px 头像，开启 showRowSubtitle 恢复双行与 40px 头像', () => {
  const profiles = [
    { name: 'default', displayName: '默认助手', isDefault: true, gatewayId: 'gw-a', gatewayLabel: 'Node-A' },
  ];
  const groups = [
    { roomId: 'room-1', name: '设计评审群', members: ['default', 'arch'], lastMessage: '请看下新版侧边栏', updatedAt: Date.now(), gatewayId: 'gw-a', gatewayLabel: 'Node-A' },
  ];
  const sessions = [
    { id: 'sess-1', title: '单行模式会话', botName: 'default', preview: '隐藏掉这段摘要', timestamp: Date.now(), gatewayId: 'gw-a', gatewayLabel: 'Node-A' },
  ];
  const baseInput = {
    activeSessionId: 'sess-1',
    profiles,
    groups,
    sessions,
    profileName: 'default',
    searchQuery: '',
    gatewayCount: 2,
    showGatewayBadge: true,
    collapsed: { bots: false, groups: false, sessions: false },
    nowMs: Date.now(),
  };

  const singleModel = buildMobileHomeModel({ ...baseInput, showRowSubtitle: false });
  assert.equal(singleModel.showRowSubtitle, false);

  const detailedModel = buildMobileHomeModel(baseInput);
  assert.equal(detailedModel.showRowSubtitle, true);

  const settingsSnapshot = {
    isOpen: false,
    section: 'appearance',
    theme: 'obsidian-gold',
    locale: 'zh',
    fontPrefs: { uiFont: 'system', monoFont: 'jetbrains-mono', sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    gateway: { status: 'connected', url: 'https://gw.example', username: '', hasPassword: false, profileName: 'default', token: '' },
    providerViews: { status: 'ready', data: [] },
    appVersion: '0.1.0',
  };
  const commonProps = {
    homeTab: 'chats',
    allProfiles: profiles,
    groupAvatars: profiles,
    activeBotName: 'default',
    gatewayConnected: true,
    gatewayConnecting: false,
    searchOpen: false,
    settingsSnapshot,
    modelDetails: [],
    onSelectHomeTab: () => {},
    onSelectBotSubpage: () => {},
    onOpenSettings: () => {},
    onOpenSettingsGateway: () => {},
    onOpenSearch: () => {},
    onCloseSearch: () => {},
    onSearchChange: () => {},
    onOpenNewChat: () => {},
    onToggleSection: () => {},
    onSelectBot: () => {},
    onSelectGroup: () => {},
    onSelectSession: () => {},
    onOpenActionSheet: () => {},
    settingsActions: {},
  };

  const singleHtml = renderToStaticMarkup(React.createElement(MobileHomeScreen, { ...commonProps, model: singleModel }));
  assert.match(singleHtml, /data-row-density="single-line"/);
  assert.match(singleHtml, /m-entity-row--single-line/);
  assert.doesNotMatch(singleHtml, /m-entity-row__subtitle/);
  assert.match(singleHtml, /data-gateway-badge="Node-A"/);
  assert.match(singleHtml, /width:\s*32px;\s*height:\s*32px/);

  const detailedHtml = renderToStaticMarkup(React.createElement(MobileHomeScreen, { ...commonProps, model: detailedModel }));
  assert.match(detailedHtml, /data-row-density="detailed"/);
  assert.match(detailedHtml, /m-entity-row__subtitle/);
  assert.match(detailedHtml, /隐藏掉这段摘要/);
  assert.match(detailedHtml, /width:\s*40px;\s*height:\s*40px/);

  const newChatHtml = renderToStaticMarkup(
    React.createElement(MobileNewChatSheet, {
      open: true,
      step: 'compose',
      targetKind: 'bot',
      targetBot: 'default',
      groupMembers: [],
      groupName: '',
      allProfiles: profiles,
      gatewayConnected: true,
      selectedModel: 'gpt-4o',
      availableModels: ['gpt-4o'],
      modelDetails: [],
      attachments: [],
      dockNotice: '文件大小超过 50MB 上限，已自动拦截',
      onClose: () => {},
      onSetStep: () => {},
      onSelectBot: () => {},
      onSetGroupMembers: () => {},
      onSetGroupName: () => {},
      onSubmitFirstMessage: () => {},
      onSelectModel: () => {},
      onOpenAttachmentPicker: () => {},
      onRemoveAttachment: () => {},
    }),
  );
  assert.match(newChatHtml, /class="m-stage__notice" role="status"/);
  assert.match(newChatHtml, /文件大小超过 50MB 上限/);

  // MobileSettingsPage appearance 子页三大旗舰点云选项完整渲染与点击派发
  setLocale('zh-CN');
  const activityVariants = [];
  const appearanceDriver = createHookDriver();
  const appearanceMount = appearanceDriver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'appearance',
      snapshot: {
        locale: 'zh',
        platform: 'android',
        appVersion: '0.1.0',
        gateway: { status: 'connected', url: 'https://gw.example', latencyMs: 12 },
        providerViews: { status: 'ready', data: [] },
        fontPrefs: { uiFont: 'system', codeFont: 'system', sizeScale: 'default' },
        activityVariant: 'surf-ribbon',
      },
      appearancePref: 'dark',
      gatewayForm: {
        draft: { url: '', username: '', password: '', profileName: 'default' },
        onDraftChange: () => {},
        testedDraft: null,
        onTested: () => {},
      },
      settingsActions: {
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: (variant) => activityVariants.push(variant),
      },
      onSetAppearancePreference: () => {},
      onSelectSubpage: () => {},
      onClose: () => {},
    }),
  );
  const chipButtons = findAll(appearanceMount.tree, (n) => n.type === 'button' && Boolean(n.props?.['data-activity-variant']));
  assert.equal(chipButtons.length, 3);
  chipButtons.forEach((btn) => btn.props.onClick());
  assert.deepEqual(activityVariants, ['surf-ribbon', 'torus-mesh', 'mobius-band']);
  appearanceMount.unmount();
});
