// Offline rendering fixture for the production settings components. No gateway or account required.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToolCapsuleSlot } from '../../packages/ui/src/lib/middlePodHelpers.js';
import { replaceToolMarkup } from '../../packages/ui/src/components-react/conversation/toolDisclosure.js';
import { setLocale } from '../../packages/ui/src/i18n/index.js';
import { fluxAppearance, fluxSurface } from '../../packages/ui/src/tokens/flux.js';
import { MobileSettingsPage } from '../../packages/ui/src/components-react/mobile/MobileSettingsPage.js';
import { GatewayManageSubpage } from '../../packages/ui/src/components-react/settings/GatewayManageSubpage.js';
import { SettingsModal } from '../../packages/ui/src/components-react/settings/SettingsModal.js';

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
const bound = screen === 'gateway' || screen === 'gateway-window';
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
const slot = document.getElementById('root');
function ProjectSettings() {
  const [selected, select] = React.useState(gateway.id);
  const auth = screen === 'gateways';
  return <MobileSettingsPage open subpage={auth ? 'gateway' : 'projects'} appearancePref={dark ? 'dark' : 'light'}
    snapshot={{
      gateway, gateways: [{ ...gateway, status: auth ? 'auth_error' : gateway.status },
        { ...gateway, id: 'work', name: 'Work', isDefault: false, url: 'https://work.example.test' }],
      selectedGatewayId: selected, theme, fontPrefs: { sizeScale }, busy: false,
      providerViews: { status: 'ready', data: [] }, projects: { status: 'ready', data: [] },
    }}
    settingsActions={{ onSelectSettingsGateway: select, onAddGateway: noop, onRefreshProjects: noop, onCreateProject: noop, onConnectGatewayInstance: noop }}
    onClose={noop} onSelectSubpage={noop} onSetAppearancePreference={noop}
  />;
}
function GatewayDetail() {
  const [current, update] = React.useState({
    ...gateway, name: 'Studio Mac', version: '0.22.5', isDefault: false,
    relayInstanceId: screen === 'gateway-window' ? 'studio-relay' : undefined,
  });
  const [open, setOpen] = React.useState(true);
  const patch = changes => update(prev => ({ ...prev, ...changes }));
  const actions = {
    onClose: () => setOpen(false),
    onStartDirectRelayInstall: noop, onCheckGatewayPluginUpdate: noop,
    onUpdateGateway: async (_, { routePolicy, name }) => {
      patch({ routePolicy, name });
      return { ok: true };
    },
    onSetDefaultGateway: async () => { patch({ isDefault: true }); return { ok: true }; },
    onToggleGatewayEnabled: async (_, enabled) => patch({ enabled, status: enabled ? 'connected' : 'disabled' }),
    onDisconnectGatewayInstance: () => patch({ status: 'offline' }),
    onConnectGatewayInstance: async () => patch({ status: 'connected' }),
    onReprobeGatewayRoutes: async () => false,
  };
  if (screen === 'gateway-window') {
    const other = { ...gateway, id: 'office', name: 'Office', url: 'https://office.example.test', isDefault: !current.isDefault };
    return <SettingsModal actions={actions} snapshot={{
      isOpen: open, section: 'gateway', theme, gateway: current, gateways: [current, other],
      selectedGatewayId: current.id, relayAccount: { status: 'signed_in', instances: [] },
    }} />;
  }
  return <GatewayManageSubpage gateway={current} cloudSignedIn hideBackHeader={mobile} mobileSheet={mobile}
    showDefaultOption onBack={noop} onBindRelay={noop} onOpenCloudLogin={noop} actions={actions} />;
}
if (screen === 'tools') {
  // Use the same static markup and patch path as the desktop stream writer.
  for (const [name, value] of Object.entries(fluxSurface(theme, 'desktop'))) slot.style.setProperty(name, value);
  slot.setAttribute('data-flux-island', '');
  window.patchTools = toolCalls => replaceToolMarkup(slot, renderToolCapsuleSlot({ content: '', toolCalls }));
} else if (['projects', 'offline', 'gateways'].includes(screen)) {
  createRoot(slot).render(<ProjectSettings />);
} else {
  createRoot(slot).render(<div data-flux-island="" data-open="true" data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-settings-page m-no-swipe m-settings-embedded-panel' : 'flux-settings'}
    style={{ ...fluxSurface(theme, density, sizeScale), background: 'var(--panel)', color: 'var(--foreground)' }}>
    <GatewayDetail />
  </div>);
}
