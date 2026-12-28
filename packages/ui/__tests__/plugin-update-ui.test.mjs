import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GatewayManageSubpage } from '../dist/components-react/settings/GatewayManageSubpage.js';
import { setLocale } from '../dist/index.js';
import { createHookDriver, findByTestId } from './helpers/reactHookDriver.mjs';
import { Switch } from '../dist/components-react/primitives/Switch.js';
import { GatewaySettingsPanel } from '../dist/components-react/settings/GatewaySettingsPanel.js';
import { RailBrandFooter } from '../dist/components-react/RailBrandFooter.js';
import { Titlebar } from '../dist/components-react/Titlebar.js';
import { GatewayHealthPopover } from '../dist/components-react/GatewayHealthPopover.js';
import { MobileHomeScreen } from '../dist/components-react/mobile/MobileHomeScreen.js';
import { MobileSettingsPage } from '../dist/components-react/mobile/MobileSettingsPage.js';
import { SettingsModal } from '../dist/components-react/settings/SettingsModal.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function makeDirectGatewayWithUpdate(phase = 'available', overrides = {}) {
  return {
    id: 'gw_direct_1',
    name: 'Studio Direct',
    url: 'http://127.0.0.1:9119',
    enabled: true,
    status: 'connected',
    routeKind: 'direct',
    hasRelay: false,
    pluginUpdate: {
      gatewayId: 'gw_direct_1',
      installed: true,
      checkedAtMs: 1_000,
      phase,
      currentVersion: '0.1.9',
      currentSha: '1111111111111111111111111111111111111111',
      latestVersion: '0.1.10',
      latestSha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
      updateTarget: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
      updateAvailable: phase !== 'up_to_date' && phase !== 'updated',
      autoUpdateSupported: phase !== 'manual_required',
      provenanceClass: phase === 'manual_required' ? 'manual' : 'git',
      manualCommand:
        phase === 'manual_required'
          ? 'hermes plugins install https://github.com/heyhongbro/hermes-flux-relay-plugin --force && hermes gateway restart'
          : 'hermes plugins update hermes-flux-relay && hermes gateway restart',
      ...overrides,
    },
  };
}

function makeActions(extra = {}) {
  return {
    onClose: () => {},
    onSelectSection: () => {},
    onThemeChange: () => {},
    onLocaleChange: () => {},
    onFontPrefsChange: () => {},
    onActivityVariantChange: () => {},
    onConversationWidthChange: () => {},
    ...extra,
  };
}

test('design system architectural invariants: no GatewayPluginUpdateCard, ::after 44px touch halo, and L3 popover toast CSS', () => {
  const forbiddenCard = path.join(REPO_ROOT, 'packages/ui/src/components-react/settings/GatewayPluginUpdateCard.tsx');
  assert.equal(fs.existsSync(forbiddenCard), false, 'GatewayPluginUpdateCard.tsx must NOT exist; reuse shared settings components inside GatewayManageSubpage.tsx');

  const mobileShellCss = fs.readFileSync(path.join(REPO_ROOT, 'packages/ui/src/styles/mobile-shell.css'), 'utf8');
  assert.match(mobileShellCss, /\.m-settings-embedded-panel button[\s\S]*::after[\s\S]*inset:\s*-6px/, 'embedded panel compact buttons must expand touch area to 44px via ::after { inset: -6px }');
  assert.doesNotMatch(mobileShellCss, /\.m-settings-embedded-panel button[\s\S]*::before\s*\{\s*content:\s*'';[\s\S]*inset:\s*-4px/, 'old ::before { inset: -4px } 40px halo must be removed');

  const desktopCss = fs.readFileSync(path.join(REPO_ROOT, 'packages/desktop/src/renderer/styles.css'), 'utf8');
  assert.match(desktopCss, /\.flux-floating-toast\b/, 'styles.css must define .flux-floating-toast');
  assert.match(desktopCss, /\.flux-floating-toast[\s\S]*border-radius:\s*var\(--radius-window,\s*12px\)/, 'toast must use L3 window radius 12px');
  assert.match(desktopCss, /\.flux-floating-toast[\s\S]*background:\s*var\(--popover\)/, 'toast must use --popover L3 surface');
  assert.match(desktopCss, /\.flux-floating-toast[\s\S]*width:\s*max-content/, 'toast must not shrink inside flex/viewport');
});

test('GatewayManageSubpage renders native plugin update section for Direct and Relay gateways with mobile touch targets', () => {
  const gw = makeDirectGatewayWithUpdate('available');
  const html = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: gw,
      cloudSignedIn: false,
      canRemove: true,
      hideBackHeader: true,
      mobileSheet: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );

  assert.match(html, /data-settings-anchor="gateway-plugin-update"/);
  assert.match(html, /data-testid="gateway-plugin-update-btn"/);
  assert.match(html, /a1b2c3d/, '40-char SHA must render as 7-char short SHA');
  assert.doesNotMatch(html, /va1b2c3d/, 'must never prefix commit SHAs with v');

  const updateBtnMatch = html.match(/<button[^>]*data-testid="gateway-plugin-update-btn"[^>]*>/);
  assert.ok(updateBtnMatch, 'must render update button');
  assert.match(updateBtnMatch[0], /data-density="mobile"/);
  assert.match(updateBtnMatch[0], /min-h-11|after:-inset-y-2/);

  // Verify consent modal, manual migration strip, and restart_manual_required strip
  const consentHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('consent_required', {
        consent: { sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2', deltaLines: ['network: relay-pop.eu'] },
      }),
      cloudSignedIn: false,
      canRemove: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.match(consentHtml, /data-testid="gateway-plugin-consent-dialog"/);
  assert.match(consentHtml, /network: relay-pop\.eu/);

  const manualHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('manual_required'),
      cloudSignedIn: false,
      canRemove: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.match(manualHtml, /hermes plugins install https:\/\/github\.com\/heyhongbro\/hermes-flux-relay-plugin --force/);
});

test('Multi-surface reminders (GatewaySettingsPanel, RailBrandFooter, GatewayHealthPopover, MobileHomeScreen, MobileSettingsPage) work for Direct gateways too', () => {
  const gw = makeDirectGatewayWithUpdate('available');
  const summary = {
    totalCount: 1,
    updateAvailableCount: 1,
    updatingCount: 0,
    restartManualCount: 0,
    hasUpdates: true,
    primaryGatewayId: gw.id,
    items: [{ gatewayId: gw.id, gatewayName: gw.name, isRelay: false, state: gw.pluginUpdate }],
  };
  const snapshot = {
    isOpen: true,
    section: 'gateway',
    gateways: [gw],
    selectedGatewayId: gw.id,
    theme: 'aura-dark',
    locale: 'zh',
    fontPrefs: { uiFont: 'system', codeFont: 'mono', textSize: 'default' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    profiles: { status: 'idle' },
    mcp: { status: 'idle' },
    skills: { status: 'idle' },
    bots: [],
    botManagement: { status: 'idle', roster: [], activeBotId: '', availableModels: [], isBusy: false, wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: true, mirrorCredentials: true }, busy: false }, exitPrompt: null },
    scopedProfile: 'default',
    providerViews: { status: 'idle' },
    providerFailures: [],
    subscriptionCatalog: { status: 'idle' },
    customEndpoints: { status: 'idle' },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    gateway: { url: gw.url, username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 12 },
    platform: 'linux',
    busy: false,
    presenceLayout: 'stage',
    pluginUpdateSummary: summary,
  };

  const panelHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot,
      actions: makeActions(),
      gateway: { draft: { url: gw.url, username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  assert.match(panelHtml, /data-testid="gateway-plugin-list-update-btn-gw_direct_1"/);

  const footerHtml = renderToStaticMarkup(
    React.createElement(RailBrandFooter, {
      gatewayConnected: true,
      gateways: [{ gatewayId: gw.id, name: gw.name, status: 'connected', connected: true, pluginUpdateAvailable: true, pluginUpdateTarget: 'a1b2c3d' }],
      pluginUpdateSummary: summary,
    }),
  );
  assert.match(footerHtml, /data-testid="rail-plugin-update-dot"/);

  const popoverHtml = renderToStaticMarkup(
    React.createElement(GatewayHealthPopover, {
      gateways: [{ gatewayId: gw.id, name: gw.name, status: 'connected', connected: true, pluginUpdateAvailable: true, pluginUpdateTarget: 'a1b2c3d' }],
      onClose: () => {},
      onManageGatewayPluginUpdate: () => {},
    }),
  );
  assert.match(popoverHtml, /data-testid="gw-health-plugin-update-gw_direct_1"/);

  const mobileSettingsHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      snapshot,
      settingsActions: makeActions(),
      subpage: 'root',
      onSelectSubpage: () => {},
      onBack: () => {},
    }),
  );
  assert.match(mobileSettingsHtml, /data-testid="mobile-settings-gateway-plugin-badge"/);

  const emptySection = (kind) => ({ kind, titleKey: 'mobile.section.sessions', count: 0, expanded: true, items: [] });
  const homeHtml = renderToStaticMarkup(
    React.createElement(MobileHomeScreen, {
      homeTab: 'chats',
      model: {
        isMultiGateway: false,
        showGatewayBadge: false,
        showRowSubtitle: true,
        searchQuery: '',
        isSearching: false,
        botsSection: emptySection('bots'),
        projectSections: [],
        folderSections: [],
        groupsSection: emptySection('groups'),
        sessionsSection: emptySection('sessions'),
        doneSection: { visible: false, expanded: false, effectiveExpanded: false, loading: false, items: [] },
        showDoneSection: false,
        profilesPhase: 'ready',
        sessionsPhase: 'ready',
        hasAnyResult: false,
      },
      allProfiles: [],
      groupAvatars: new Map(),
      activeBotName: '',
      gatewayConnected: true,
      gatewayConnecting: false,
      connectionPhase: 'connected',
      searchOpen: false,
      settingsSnapshot: snapshot,
      modelDetails: new Map(),
      onSelectHomeTab: () => {},
      onSelectBotSubpage: () => {},
      onOpenSettings: () => {},
      onOpenSettingsGateway: () => {},
      onOpenSearch: () => {},
      onCloseSearch: () => {},
      onSearchChange: () => {},
      onOpenNewChat: () => {},
      onToggleSection: () => {},
      onToggleContainer: () => {},
      onToggleDoneSection: () => {},
      onRetryDoneSection: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenActionSheet: () => {},
    }),
  );
  assert.match(homeHtml, /data-testid="mobile-settings-update-dot"/);

  // SettingsModal section nav badge works when pluginUpdateSummary.hasUpdates is true
  const modalHtml = renderToStaticMarkup(
    React.createElement(SettingsModal, {
      snapshot,
      actions: makeActions(),
    }),
  );
  assert.match(modalHtml, /data-testid="settings-gateway-plugin-dot"/);

  // Additional phases & fallback branches for full UI coverage
  for (const [phase, extra] of [
    ['scan_caution', { scanFindings: [{ severity: 'medium', category: 'exec', path: 'a.py', line: 3, message: 'warn' }] }],
    ['scan_blocked', { errorMessage: 'danger' }],
    ['failed', { autoUpdateSupported: true, errorMessage: 'network error' }],
    ['restart_manual_required', { autoUpdateSupported: true, errorMessage: '401 Unauthorized' }],
    ['manual_required', { provenanceClass: 'manual', needsFixing: 'min_hermes', minHermes: '0.25.0' }],
    ['manual_required', { provenanceClass: 'self_cloned' }],
    ['manual_required', { provenanceClass: 'pinned', currentSha: 'abcdef1234567890' }],
    ['checking', {}],
    ['updated', {}],
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(GatewayManageSubpage, {
        gateway: makeDirectGatewayWithUpdate(phase, extra),
        cloudSignedIn: false,
        canRemove: false,
        hideBackHeader: false,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: makeActions(),
      }),
    );
    assert.match(html, /data-settings-anchor="gateway-plugin-update"/);
  }

  // MobileSettingsPage >1 updates count badge
  const multiSummary = { ...summary, updateAvailableCount: 2 };
  const multiMobileSettingsHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      snapshot: { ...snapshot, pluginUpdateSummary: multiSummary, gateways: [gw, { ...gw, id: 'gw_direct_2' }] },
      settingsActions: makeActions(),
      subpage: 'root',
      onSelectSubpage: () => {},
      onBack: () => {},
    }),
  );
  assert.match(multiMobileSettingsHtml, /data-testid="mobile-settings-gateway-plugin-badge"/);

  // RailBrandFooter & Titlebar click branches (collapsed rail badge + direct plugin update jump vs fallback)
  const RailFooterFn = RailBrandFooter;
  const TitlebarFn = Titlebar;
  const collectByTestId = (node, id, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      node.forEach((n) => collectByTestId(n, id, out));
      return out;
    }
    if (node.props?.['data-testid'] === id || node.props?.id === id) out.push(node);
    if (node.props?.children) collectByTestId(node.props.children, id, out);
    return out;
  };
  let jumpedId = null;
  let managed = 0;
  let openedSettings = 0;
  const footerTree = RailFooterFn({
    gatewayConnected: true,
    pluginUpdateSummary: summary,
    onManageGateways: () => { managed += 1; },
    onManageGatewayPluginUpdate: (id) => { jumpedId = id; },
  });
  collectByTestId(footerTree, 'rail-gateway-health-btn')[0].props.onClick();
  assert.equal(jumpedId, 'gw_direct_1');

  const footerFallbackTree = RailFooterFn({
    gatewayConnected: true,
    onManageGateways: () => { managed += 1; },
  });
  collectByTestId(footerFallbackTree, 'rail-gateway-health-btn')[0].props.onClick();
  assert.equal(managed, 1);

  let tbJumpId = null;
  const tbTree = TitlebarFn({
    platform: 'linux',
    isMaximized: false,
    gatewayConnected: true,
    leftRailCollapsed: true,
    inspectorCollapsed: true,
    pluginUpdateSummary: summary,
    onMinimize: () => {},
    onMaximize: () => {},
    onClose: () => {},
    onToggleLeftRail: () => {},
    onToggleInspector: () => {},
    onOpenSettings: () => { openedSettings += 1; },
    onManageGatewayPluginUpdate: (id) => { tbJumpId = id; },
  });
  collectByTestId(tbTree, 'btn-open-settings')[0].props.onClick();
  assert.equal(tbJumpId, 'gw_direct_1');

  const tbFallbackTree = TitlebarFn({
    platform: 'linux',
    isMaximized: false,
    gatewayConnected: true,
    leftRailCollapsed: false,
    inspectorCollapsed: true,
    pluginUpdateSummary: summary,
    onMinimize: () => {},
    onMaximize: () => {},
    onClose: () => {},
    onToggleLeftRail: () => {},
    onToggleInspector: () => {},
    onOpenSettings: () => { openedSettings += 1; },
  });
  collectByTestId(tbFallbackTree, 'btn-open-settings')[0].props.onClick();
  assert.equal(openedSettings, 1);

  // RailBrandFooter click with hasUpdates=true & omitted onManageGatewayPluginUpdate falls back to onManageGateways
  let fallbackManaged = 0;
  const footerNoJumpTree = RailFooterFn({
    gatewayConnected: true,
    pluginUpdateSummary: summary,
    onManageGateways: () => { fallbackManaged += 1; },
  });
  collectByTestId(footerNoJumpTree, 'rail-gateway-health-btn')[0].props.onClick();
  assert.equal(fallbackManaged, 1);

  // Titlebar click with leftRailCollapsed=true, hasUpdates=true & omitted onManageGatewayPluginUpdate falls back to onOpenSettings
  let fallbackSettingsOpened = 0;
  const tbNoJumpTree = TitlebarFn({
    platform: 'linux',
    isMaximized: false,
    gatewayConnected: true,
    leftRailCollapsed: true,
    inspectorCollapsed: true,
    pluginUpdateSummary: summary,
    onMinimize: () => {},
    onMaximize: () => {},
    onClose: () => {},
    onToggleLeftRail: () => {},
    onToggleInspector: () => {},
    onOpenSettings: () => { fallbackSettingsOpened += 1; },
  });
  collectByTestId(tbNoJumpTree, 'btn-open-settings')[0].props.onClick();
  assert.equal(fallbackSettingsOpened, 1);

  // GatewayManageSubpage renders cleanly when pluginUpdate is omitted or installed=false
  const notInstalledHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: {
        ...gw,
        pluginUpdate: { ...gw.pluginUpdate, installed: false, updateAvailable: false },
      },
      cloudSignedIn: false,
      canRemove: false,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.doesNotMatch(notInstalledHtml, /data-testid="gateway-plugin-update-btn"/);

  const undefinedPluginHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: { ...gw, pluginUpdate: undefined },
      cloudSignedIn: false,
      canRemove: false,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.doesNotMatch(undefinedPluginHtml, /data-testid="gateway-plugin-update-btn"/);

  // GatewaySettingsPanel covers latestVersion/latestSha/title fallback chains on both desktop & mobile rows
  const gwShaFallback = makeDirectGatewayWithUpdate('available', {
    updateTarget: null,
    latestVersion: null,
    latestSha: 'fedcba9876543210',
  });
  const gwAllNullFallback = makeDirectGatewayWithUpdate('available', {
    updateTarget: null,
    latestVersion: null,
    latestSha: null,
  });
  gwAllNullFallback.id = 'gw_direct_2';
  const fallbackPanelProps = {
    snapshot: { ...snapshot, gateways: [gwShaFallback, gwAllNullFallback] },
    actions: makeActions(),
    gateway: { draft: { url: gw.url, username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
  };
  const desktopFallbackHtml = renderToStaticMarkup(React.createElement(GatewaySettingsPanel, fallbackPanelProps));
  assert.match(desktopFallbackHtml, /fedcba9/);
  const mobileFallbackHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      ...fallbackPanelProps,
      mobileShell: { onNestedNavChange: () => {} },
    }),
  );
  assert.match(mobileFallbackHtml, /fedcba9/);
  assert.match(mobileFallbackHtml, /<button[^>]*data-action-size="true"[^>]*data-testid="gateway-plugin-list-update-btn-gw_direct_2"/);
  assert.match(mobileFallbackHtml, /gateway-plugin-list-update-btn-gw_direct_2[^>]*>[^<]*(插件更新|Relay Plugin Update)/);

  // Toast box-sizing, ModalShell gap-3, and Titlebar bg-warning dot invariants
  const desktopCss = fs.readFileSync(path.join(REPO_ROOT, 'packages/desktop/src/renderer/styles.css'), 'utf8');
  assert.match(desktopCss, /\.flux-floating-toast\s*\{[^}]*box-sizing:\s*border-box/);
  const modalShellSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages/ui/src/components-react/patterns/ModalShell.tsx'), 'utf8');
  assert.match(modalShellSrc, /gap-3['",][^>]*>\{footer\}<\/div>/);
  const tbWarnTree = TitlebarFn({
    platform: 'linux',
    isMaximized: false,
    gatewayConnected: true,
    leftRailCollapsed: true,
    inspectorCollapsed: true,
    pluginUpdateSummary: summary,
    onMinimize: () => {},
    onMaximize: () => {},
    onClose: () => {},
    onToggleLeftRail: () => {},
    onToggleInspector: () => {},
    onOpenSettings: () => {},
  });
  const tbDot = collectByTestId(tbWarnTree, 'titlebar-settings-plugin-dot')[0];
  assert.ok(tbDot.props.className.includes('bg-warning'));
  assert.equal(tbDot.props.className.includes('titlebar-status-dot'), false);

  // Mobile GatewayManageSubpage uses SettingField + InlineStrip(surface="raised") rather than invisible nested or SettingRow shrink-0 crush
  const mobileSubpageHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('manual_required'),
      cloudSignedIn: false,
      canRemove: false,
      hideBackHeader: true,
      mobileSheet: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.match(mobileSubpageHtml, /data-testid="gateway-plugin-manual-strip"/);
  assert.match(mobileSubpageHtml, /surface-raised/);
  assert.doesNotMatch(mobileSubpageHtml, /justify-between gap-6 py-3[\s\S]*gateway-plugin-check-btn/);

  // self_cloned with linked-to reason renders verbatim reason; non-min_hermes needsFixing renders reason without falling back to legacy hint
  const selfClonedHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('manual_required', {
        provenanceClass: 'self_cloned',
        reason: 'Editable install linked to /opt/dev/hermes-flux-relay-plugin',
      }),
      cloudSignedIn: false,
      canRemove: false,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.match(selfClonedHtml, /linked to \/opt\/dev\/hermes-flux-relay-plugin/);

  const needsFixingHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('manual_required', {
        provenanceClass: 'git',
        needsFixing: 'dirty_worktree',
        reason: 'Local checkout has uncommitted edits',
      }),
      cloudSignedIn: false,
      canRemove: false,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.match(needsFixingHtml, /Local checkout has uncommitted edits/);

  // scan_blocked displays scanFindings inside error strip WITHOUT manual CLI update command
  const scanBlockedHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('scan_blocked', {
        errorMessage: 'Blocked by security scanner',
        scanFindings: [{ severity: 'high', code: 'D999', category: 'exec', message: 'Disallowed eval call', path: 'bad.py', line: 42 }],
      }),
      cloudSignedIn: false,
      canRemove: false,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.match(scanBlockedHtml, /data-testid="gateway-plugin-scan-findings"/);
  assert.match(scanBlockedHtml, /Disallowed eval call/);
  assert.doesNotMatch(scanBlockedHtml, /data-testid="gateway-plugin-manual-cmd"/);
});

test('GatewayManageSubpage and mobile plugin sheet render platform-aware keep-alive notices while updating, restarting, or reconnecting', () => {
  setLocale('zh-CN');
  for (const phase of ['updating', 'restarting', 'reconnecting']) {
    const deskHtml = renderToStaticMarkup(
      React.createElement(GatewayManageSubpage, {
        gateway: makeDirectGatewayWithUpdate(phase),
        cloudSignedIn: false,
        canRemove: false,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: makeActions(),
      }),
    );
    assert.match(deskHtml, /data-testid="gateway-plugin-update-keepalive-notice"/);
    assert.match(deskHtml, /role="status"/);
    assert.match(deskHtml, /可切换应用内其他页面/);
    assert.match(deskHtml, /请勿关闭或刷新应用/);

    const mobHtml = renderToStaticMarkup(
      React.createElement(GatewayManageSubpage, {
        gateway: makeDirectGatewayWithUpdate(phase),
        cloudSignedIn: false,
        canRemove: false,
        hideBackHeader: true,
        mobileSheet: true,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: makeActions(),
      }),
    );
    assert.match(mobHtml, /data-testid="gateway-plugin-update-keepalive-notice"/);
    assert.match(mobHtml, /前台/);
    assert.match(mobHtml, /锁屏|后台/);
  }

  for (const phase of ['checking', 'available', 'up_to_date']) {
    const html = renderToStaticMarkup(
      React.createElement(GatewayManageSubpage, {
        gateway: makeDirectGatewayWithUpdate(phase),
        cloudSignedIn: false,
        canRemove: false,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: makeActions(),
      }),
    );
    assert.doesNotMatch(html, /data-testid="gateway-plugin-update-keepalive-notice"/, `phase ${phase} must not render keep-alive notice`);
  }

  // Mobile plugin detail sheet also renders the notice when updating
  const driver = createHookDriver({}, { shallowComponents: [Switch] });
  const view = driver.mount(() =>
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('updating'),
      cloudSignedIn: false,
      canRemove: false,
      hideBackHeader: true,
      mobileSheet: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  try {
    findByTestId(view.tree, 'gateway-mobile-plugin-row').props.onClick();
    view.rerender();
    const sheetHtml = renderToStaticMarkup(findByTestId(view.tree, 'gateway-mobile-plugin-sheet'));
    assert.match(sheetHtml, /data-testid="gateway-plugin-update-keepalive-notice"/);
    assert.match(sheetHtml, /前台/);
  } finally {
    view.unmount();
  }

  setLocale('en-US');
  const enMobHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: makeDirectGatewayWithUpdate('updating'),
      cloudSignedIn: false,
      canRemove: false,
      hideBackHeader: true,
      mobileSheet: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions(),
    }),
  );
  assert.match(enMobHtml, /foreground/i);
  assert.match(enMobHtml, /locking the screen/i);
  setLocale('zh-CN');
});



