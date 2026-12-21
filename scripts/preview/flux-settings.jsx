// Offline rendering fixture for the production settings components. No gateway or account required.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { setLocale } from '../../packages/ui/src/i18n/index.js';
import { fluxAppearance, fluxSurface } from '../../packages/ui/src/tokens/flux.js';
import { MobileSettingsPage } from '../../packages/ui/src/components-react/mobile/MobileSettingsPage.js';
import { GatewayManageSubpage } from '../../packages/ui/src/components-react/settings/GatewayManageSubpage.js';

const params = new URLSearchParams(location.search);
const screen = params.get('screen');
const mobile = matchMedia('(max-width: 599px)').matches;
const density = mobile ? 'mobile' : 'desktop';
const dark = params.get('theme') === 'dark';
const theme = dark ? 'obsidian-gold' : 'jade-white';
const sizeScale = params.get('scale') || 'medium';
const locale = params.get('locale') || 'zh-CN';
setLocale(locale);
document.documentElement.lang = locale;

const noop = () => {};
const url = 'https://gateway.example.test:1520';
const bound = screen === 'gateway';
const gateway = {
  id: 'lab', name: 'Studio', url, enabled: true, isDefault: true,
  status: screen === 'offline' ? 'offline' : 'connected',
  routeKind: 'lan', activeRouteKind: 'lan', routePolicy: 'auto',
  hasRelay: bound, relayOnline: bound, latencyMs: 12,
  endpoints: [{ id: 'ep1', kind: 'lan', label: 'LAN', url, enabled: true }],
  pluginUpdate: {
    installed: true, nativeManageSupported: true, phase: 'up_to_date',
    currentVersion: '0.1.11', checkedAtMs: 1,
  },
};
const root = createRoot(document.getElementById('root'));
if (screen === 'projects' || screen === 'offline') {
  root.render(<MobileSettingsPage open subpage="projects" appearancePref={dark ? 'dark' : 'light'}
    snapshot={{
      gateway, gateways: [gateway, { ...gateway, id: 'work', name: 'Work', isDefault: false }],
      selectedGatewayId: gateway.id, theme, fontPrefs: { sizeScale }, busy: false,
      providerViews: { status: 'ready', data: [] }, projects: { status: 'ready', data: [] },
    }}
    settingsActions={{ onRefreshProjects: noop, onCreateProject: noop, onConnectGatewayInstance: noop }}
    onClose={noop} onSelectSubpage={noop} onSetAppearancePreference={noop}
  />);
} else {
  root.render(<div data-flux-island="" data-open="true" data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-settings-page m-no-swipe m-settings-embedded-panel' : 'flux-settings'}
    style={{ ...fluxSurface(theme, density, sizeScale), background: 'var(--panel)', color: 'var(--foreground)' }}>
    <GatewayManageSubpage gateway={gateway} cloudSignedIn hideBackHeader={mobile} mobileSheet={mobile}
      onBack={noop} onBindRelay={noop} onOpenCloudLogin={noop}
      actions={{ onStartDirectRelayInstall: noop, onCheckGatewayPluginUpdate: noop }} />
  </div>);
}
