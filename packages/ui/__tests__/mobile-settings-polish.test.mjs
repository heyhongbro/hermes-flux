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
  SettingsGatewayScopeBar,
  MobileSettingsPage,
  Switch,
} from '../dist/index.js';
import { EntityGatewayBadgePill } from '../dist/components-react/RailEntityRow.js';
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

test('GeneralSettingsPanel 与 MobileSettingsPage 均暴露 showGatewayBadge 开关', () => {
  setLocale('zh-CN');
  const desktopChanges = [];
  const desktopDriver = createHookDriver({}, { shallowComponents: [Switch] });
  const desktopMount = desktopDriver.mount(() =>
    React.createElement(GeneralSettingsPanel, {
      snapshot: {
        locale: 'zh',
        leftRailLayout: 'dual-rail',
        presenceLayout: 'stage',
        followUpMode: 'steer',
        orgPrefs: { ...DEFAULT_CONVERSATION_ORG_PREFS },
      },
      actions: {
        onLocaleChange: () => {},
        onLeftRailLayoutChange: () => {},
        onPresenceLayoutChange: () => {},
        onConversationOrgPrefsChange: (patch) => desktopChanges.push(patch),
      },
    }),
  );
  const desktopSwitches = findAll(desktopMount.tree, (n) => n.type === Switch);
  assert.equal(desktopSwitches.length, 3);
  desktopSwitches[2].props.onCheckedChange(true);
  assert.deepEqual(desktopChanges, [{ showGatewayBadge: true }]);
  desktopMount.unmount();

  const mobileChanges = [];
  const mobileDriver = createHookDriver();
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
        activityVariant: 'prolate-lattice',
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
  assert.equal(mobileSwitch.props['aria-checked'], false);
  mobileSwitch.props.onClick();
  assert.deepEqual(mobileChanges, [{ showGatewayBadge: true }]);
  mobileMount.unmount();
});

test('SettingsGatewayScopeBar 紧凑单行渲染与 GatewaySettingsPanel 克制轮廓添加按钮', () => {
  setLocale('zh-CN');
  const scopeHtml = renderToStaticMarkup(
    React.createElement(SettingsGatewayScopeBar, {
      gateways: [
        { id: 'gw-1', name: 'Gateway-A', url: 'https://a.example', enabled: true, status: 'connected', isDefault: true },
        { id: 'gw-2', name: 'Gateway-B', url: 'https://b.example', enabled: true, status: 'offline', isDefault: false },
      ],
      selectedGatewayId: 'gw-1',
      onSelectGateway: () => {},
      onOpenGatewaySettings: () => {},
      children: React.createElement('div', null, 'body'),
    }),
  );
  assert.ok(scopeHtml.includes('m-settings-scope-bar'));
  assert.ok(scopeHtml.includes('m-settings-scope-select'));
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
        activityVariant: 'prolate-lattice',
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
