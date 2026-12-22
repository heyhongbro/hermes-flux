// Offline rendering fixture for the production settings components. No gateway or account required.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { BUILTIN_BLUEPRINTS } from '../../packages/core/src/automation/blueprintCatalog.js';
import { MobileAutomationScreen } from '../../packages/ui/src/components-react/automation/MobileAutomationScreen.js';
import { MarkdownBlock } from '../../packages/ui/src/components-react/conversation/MarkdownBlock.js';
import { TurnGroup } from '../../packages/ui/src/components-react/conversation/TurnGroup.js';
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
      providerViews: { status: 'ready', data: [] },
      projects: { status: 'ready', data: [{ id: 'sample', name: 'Sample', path: '/workspace/sample' }] },
    }}
    settingsActions={{ onSelectSettingsGateway: select, onAddGateway: noop, onRefreshProjects: noop, onCreateProject: noop, onDeleteProject: noop, onConnectGatewayInstance: noop }}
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
if (screen?.startsWith('automation-')) {
  const job = {
    jobId: 'sample', profile: 'default', name: 'AQI · 07:30 / 15:30', schedule: '30 7,15 * * *',
    enabled: true, status: 'active', noAgent: true, deliver: 'origin', repeat: null, continuity: false,
  };
  const snapshot = {
    activeTab: 'jobs', profiles: [{ id: 'default', name: 'default', displayName: 'Studio' }],
    jobsState: { status: 'ready', data: [job] }, runStatesByJobId: {}, pendingJobIds: [],
    blueprintsState: { status: 'ready', data: BUILTIN_BLUEPRINTS },
    gatewayConnected: true, gateways: [gateway], profileFilter: 'all',
  };
  const overlay = screen === 'automation-launch' ? { kind: 'launch', blueprint: BUILTIN_BLUEPRINTS[0] }
    : screen === 'automation-create' ? { kind: 'create' } : { kind: 'detail', jobKey: 'default::sample' };
  // The overlay resolves its portal host during render, before React mounts children.
  slot.className = 'm-shell';
  slot.dataset.fluxIsland = '';
  slot.dataset.fluxDensity = 'mobile';
  slot.dataset.variant = fluxAppearance(theme);
  for (const [name, value] of Object.entries(fluxSurface(theme, density, sizeScale))) {
    slot.style.setProperty(name, value);
  }
  createRoot(slot).render(
    <MobileAutomationScreen snapshot={snapshot} actions={{}} overlay={overlay}
      onChangeOverlay={noop} onOpenSettingsGateway={noop} />
  );
} else if (screen === 'code-block') {
  const logs = [
    '15:22:49  WARN gateway token mint failed: control plane request timed out while waiting for the upstream response after 30000 ms',
    '15:39:09  WARN initial authorized devices sync failed: control plane temporarily unavailable',
  ];
  const content = ['~~~', ...logs, '~~~', '', '~~~sh', 'npm run build', '~~~'].join('\n');
  createRoot(slot).render(<div data-flux-island="" data-flux-density={density} data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-shell' : undefined}
    style={{ '--chat-text-code': '12px', '--chat-text-code-lh': '18px', ...fluxSurface(theme, density, sizeScale),
      background: 'var(--card)', color: 'var(--foreground)', padding: 16 }}>
    <div id="conversation-stream" style={{ maxWidth: 760, margin: 'auto', width: '100%' }}>
      <MarkdownBlock content={content} className="conv-message__body" anchorId="demo-code" />
    </div>
  </div>);
} else if (screen === 'turn-trace' || screen === 'turn-history') {
  const en = locale === 'en-US';
  const thoughts = en
    ? ['Read the shared connection metrics.', 'Check whether the delay repeats.', 'Order the events by timestamp.\n\nThe adapter was ready after five seconds. The handshake took another 300 ms.', 'Compare connection timings across all recorded attempts and check the slowest stage.']
    : ['查看共享指标库中的连接记录。', '检查慢连接能否稳定复现。', '按时间顺序整理连接日志。\n\n适配器在 5 秒后就绪，随后用 0.3 秒完成握手。', '对比各阶段耗时，定位连接延迟。'];
  const messages = thoughts.map((thought, i) => ({ id: 'step-' + i, role: 'assistant', content: '', thought, thoughtDurationMs: 2150 }));
  const toolCalls = ['read_file','execute_shell','search_files'].map((name, i) => ({
    id: 'item-' + i, name, status: dark && i === 2 ? 'failed' : 'completed',
    args: ['gateway.log','sqlite3 metrics.db','adapter connected'][i],
    durationMs: [200,800,400][i], output: dark && i === 2 ? 'Permission denied' : 'OK',
  }));
  // Match gateway replay: each call lives on the same history row as its thought.
  toolCalls.forEach((call, i) => { messages[i].toolCalls = [call]; });
  if (screen === 'turn-history') {
    messages.length = 0;
    for (let i = 0; i < 84; i++) {
      messages.push({
        id: 'step-' + i, role: 'assistant', content: '', thought: thoughts[i % thoughts.length],
        toolCalls: [{ ...toolCalls[1], id: 'item-' + i, args: 'inspect-log --entry ' + i }],
      });
    }
  }
  createRoot(slot).render(<div data-flux-island="" data-flux-density={density} data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-shell' : 'flux-body-container'}
    style={{ ...fluxSurface(theme, density, sizeScale), background: 'var(--card)', color: 'var(--foreground)',
      '--chat-text-meta': 'var(--fs-action)', '--chat-text-micro': 'var(--fs-aux)', padding: 16 }}>
    <div id="conversation-stream" style={{ maxWidth: 840, margin: 'auto' }}>
      <TurnGroup messages={messages} mode="scratchpad" compactTrace={mobile} isLastTurn isStreaming={false}/>
    </div>
  </div>);
} else if (screen === 'tools') {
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
