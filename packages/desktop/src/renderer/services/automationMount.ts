/**
 * 定时任务与蓝图看板挂载桥接层 (services/automationMount.ts)
 *
 * 【设计意图 (Why)】
 *   集中生成桌面全舞台看板与移动端自动化页共享的 `AutomationDashboardSnapshot` / `Actions`，
 *   管理 `#react-automation-host` 的惰性挂载与指纹去重，并负责 `/blueprint` 命令行
 *   向桌面输入框或移动端舞台输入框的无缝回填。
 */

import {
  getLocale,
  mountAutomationDashboard,
  type AutomationDashboardActions,
  type AutomationDashboardSnapshot,
  type AutomationProfileOption,
  type SettingsGatewayItem,
  type t as uiT,
} from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import type { AutomationService } from './automationService.js';

export interface AutomationMountDeps {
  openRun?: AutomationDashboardActions['openRun'];
  getState: () => AppState;
  service: AutomationService;
  t: (key: Parameters<typeof uiT>[0], params?: Record<string, string | number>) => string;
  showToast: (message: string) => void;
  render: () => void;
  resolveAgentAvatar: (name?: string, gatewayId?: string) => string;
  getGatewayItems?: () => readonly SettingsGatewayItem[];
  onSelectGateway?: (gatewayId: string) => void;
  onConnectGateway?: (gatewayId: string) => Promise<void> | void;
  onToggleGatewayEnabled?: (gatewayId: string, enabled: boolean) => Promise<void> | void;
  onOpenGatewaySettings: () => void;
  onPrefillDesktopChat?: (command: string, targetProfile?: string, gatewayId?: string) => Promise<void> | void;
  onPrefillMobileChat?: (command: string, targetProfile?: string, gatewayId?: string) => void;
  isMobileViewport?: () => boolean;
  mountDashboard?: typeof mountAutomationDashboard;
}

export interface AutomationMountController {
  buildSnapshot(): AutomationDashboardSnapshot;
  getActions(): AutomationDashboardActions;
  syncDesktopHost(): void;
  dispose(): void;
}

export async function prefillDesktopAutomationCommand(options: {
  command: string;
  targetProfile?: string;
  gatewayId?: string;
  getState: () => AppState;
  closeDashboard: () => void;
  openBotChat: (profile: string, gatewayId?: string) => Promise<void> | void;
  showToast: (message: string) => void;
  prefillMessage: string;
}): Promise<void> {
  options.closeDashboard();
  const state = options.getState();
  const targetGw =
    options.gatewayId || state.automationGatewayId || state.settingsGatewayId || state.activeGatewayId;
  if (
    options.targetProfile &&
    (state.activeFocus.type !== 'bot' ||
      state.activeFocus.botName !== options.targetProfile ||
      (options.gatewayId && state.activeFocus.gatewayId !== options.gatewayId))
  ) {
    await options.openBotChat(options.targetProfile, targetGw);
  }
  const input =
    typeof document !== 'undefined'
      ? (document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null)
      : null;
  if (input) {
    input.value = options.command;
    if (typeof Event === 'function') {
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    input.focus();
  }
  options.showToast(options.prefillMessage);
}

function buildSnapshotFingerprint(snapshot: AutomationDashboardSnapshot): string {
  const jobsSig = JSON.stringify(snapshot.jobsState);
  const bpSig = JSON.stringify(snapshot.blueprintsState);
  const runSig = Object.entries(snapshot.runStatesByJobId)
    .map(([id, run]) => `${id}:${run.phase}:${run.updatedAtMs}:${run.message ?? ''}`)
    .join(',');
  const profileSig = snapshot.profiles
    .map((p) => `${p.gatewayId}:${p.id}:${p.displayName}:${p.avatar ?? ''}`)
    .join(',');
  const gwSig = (snapshot.gateways ?? []).map((g) => `${g.id}:${g.name}:${g.status}:${g.enabled}`).join(',');
  return [
    getLocale(),
    snapshot.isOpen ? '1' : '0',
    snapshot.isFullscreen ? '1' : '0',
    snapshot.activeTab,
    snapshot.selectedGatewayId ?? '',
    snapshot.gatewayConnected ? '1' : '0',
    snapshot.profileFilter,
    snapshot.pendingJobIds.join(','),
    String(snapshot.gatewayRunning ?? ''),
    jobsSig,
    bpSig,
    runSig,
    profileSig,
    gwSig,
  ].join('::');
}

export function createAutomationMountController(deps: AutomationMountDeps): AutomationMountController {
  let updateHost: (() => void) | null = null;
  let mountedElement: HTMLElement | null = null;
  let lastFingerprint = '';

  const buildProfiles = (state: AppState): AutomationProfileOption[] => {
    const selectedGw = state.automationGatewayId || state.settingsGatewayId || state.activeGatewayId;
    const scopedProfiles = deps.service.aggregate
      ? state.profiles
      : state.profiles.filter((p) => !selectedGw || !p.gatewayId || p.gatewayId === selectedGw);
    if (scopedProfiles.length > 0) {
      return scopedProfiles.map((p) => ({
        id: p.name,
        gatewayId: p.gatewayId,
        displayName: p.displayName || p.name,
        avatar: p.avatar || deps.resolveAgentAvatar(p.name, p.gatewayId || selectedGw),
        isDefault: p.isDefault,
      }));
    }
    const fallbackName = state.profileName || 'default';
    return [
      {
        id: fallbackName,
        displayName: fallbackName,
        avatar: deps.resolveAgentAvatar(fallbackName, selectedGw),
        isDefault: true,
      },
    ];
  };

  const buildSnapshot = (): AutomationDashboardSnapshot => {
    const state = deps.getState();
    const gateways = deps.getGatewayItems?.();
    const selectedGw = state.automationGatewayId || state.settingsGatewayId || state.activeGatewayId || undefined;
    const selectedItem = gateways?.find((g) => g.id === selectedGw);
    const gatewayConnected =
      gateways?.length && deps.service.aggregate
        ? gateways.some((g) => g.enabled && g.status === 'connected')
        : selectedItem
          ? selectedItem.status === 'connected'
          : state.gatewayConnected;

    return {
      isOpen: state.isAutomationOpen,
      isFullscreen: Boolean(state.inspectorFullscreen),
      activeTab: state.automationTab,
      selectedGatewayId: selectedGw,
      ...(gateways ? { gateways } : {}),
      aggregate: deps.service.aggregate,
      gatewayConnected,
      profileFilter: state.automationProfileFilter || 'all',
      profiles: buildProfiles(state),
      jobsState: state.automationJobsState,
      blueprintsState: state.automationBlueprintsState,
      runStatesByJobId: state.automationRunStates,
      pendingJobIds: state.automationPendingJobIds,
      gatewayRunning: state.automationGatewayRunning,
    };
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      return false;
      // gate-degrade: 无剪贴板权限或受限环境下返回 false 由界面提示
    } catch {
      return false;
    }
  };

  const actions: AutomationDashboardActions = {
    readOptions: deps.service.readOptions,
    openRun: deps.openRun,
    onClose: () => deps.service.closeDashboard(),
    onToggleFullscreen: () => deps.service.toggleFullscreen(),
    onSelectTab: (tab) => deps.service.selectTab(tab),
    onSelectProfileFilter: (profile) => deps.service.selectProfileFilter(profile),
    onSelectGateway: (gatewayId) => {
      deps.onSelectGateway?.(gatewayId);
      deps.service.selectGateway(gatewayId);
    },
    ...(deps.onConnectGateway ? { onConnectGateway: deps.onConnectGateway } : {}),
    ...(deps.onToggleGatewayEnabled ? { onToggleGatewayEnabled: deps.onToggleGatewayEnabled } : {}),
    onOpenGatewaySettings: () => deps.onOpenGatewaySettings(),
    onRefresh: () => {
      void deps.service.ensureLoaded({ force: true });
    },
    onCreateJob: (draft) => deps.service.createJob(draft),
    onUpdateJob: (job, draft) => deps.service.updateJob(job, draft),
    onTogglePauseJob: (job) => deps.service.togglePauseJob(job),
    onDeleteJob: (job) => deps.service.deleteJob(job),
    onRunJobNow: (job) => deps.service.runJobNow(job),
    onCancelJobRun: (job) => deps.service.cancelJobRun(job),
    onPrefillChatCommand: (command, targetProfile, gatewayId) => {
      if (deps.isMobileViewport?.()) {
        deps.onPrefillMobileChat?.(command, targetProfile, gatewayId);
        return;
      }
      void deps.onPrefillDesktopChat?.(command, targetProfile, gatewayId);
    },
    onCopyText: copyText,
    onNotify: (message) => deps.showToast(message),
  };

  const syncDesktopHost = (): void => {
    const state = deps.getState();
    const host = typeof document !== 'undefined' ? document.getElementById('react-automation-host') : null;
    if (!host) {
      mountedElement = null;
      updateHost = null;
      lastFingerprint = '';
      return;
    }
    if (!state.isAutomationOpen && !updateHost) {
      return;
    }
    if (mountedElement !== host) {
      mountedElement = host;
      const mountFn = deps.mountDashboard ?? mountAutomationDashboard;
      updateHost = mountFn(host, buildSnapshot, actions);
      lastFingerprint = buildSnapshotFingerprint(buildSnapshot());
      return;
    }
    const nextFingerprint = buildSnapshotFingerprint(buildSnapshot());
    if (nextFingerprint !== lastFingerprint) {
      lastFingerprint = nextFingerprint;
      updateHost?.();
    }
  };

  const dispose = (): void => {
    mountedElement = null;
    updateHost = null;
    lastFingerprint = '';
  };

  return {
    buildSnapshot,
    getActions: () => actions,
    syncDesktopHost,
    dispose,
  };
}
