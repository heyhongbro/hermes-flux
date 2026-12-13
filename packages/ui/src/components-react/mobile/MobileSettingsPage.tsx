/**
 * 移动端全屏分层设置页 (MobileSettingsPage)
 *
 * 【设计意图 (Why)】
 *   贯彻「设置页收口统一系统/提供方配置，Bot 专属配置独立成页」与分级下钻菜单架构：
 *   1. 一级入口视图 (`subpage === null`)：仅呈现分组胶囊列表菜单
 *      （「系统与外观」→ 通用/外观/项目；「连接与模型服务」→ 网关连接 / 模型提供商；「关于」→ 版本与协议），
 *      彻底告别把几十个表单堆在一个超长滚动页里的“大杂烩”；
 *   2. 二级详情子页 (`subpage !== null`)：全屏平滑展开，顶部配备共享悬浮返回胶囊 `MobileFloatingBackBar`；
 *      其中 `providers` 直连共享 `ProvidersAdminPanel`（零重复代码）。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. `.m-settings-page` 层级必须高于 `.m-bot-subpage`，确保从 Bot 模型子页跳转到全局提供商管理时可见且可逐级返回；
 *   2. 嵌入的桌面组件须在 `.m-settings-embedded-panel` 与窄屏弹窗约束下保持 `>=44px` 触控热区且无横向溢出。
 *
 * 【约束与规则 (Rules)】
 *   - 仅保留系统与全局服务配置，Bot 专属字段严禁回流此页。
 */

import * as React from 'react';
import {
  Check,
  ExternalLink,
  Folder,
  Info,
  KeyRound,
  Palette,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { t, type I18nKey } from '../../i18n/index.js';
import {
  DEFAULT_CONVERSATION_ORG_PREFS,
  isProjectHidden,
  setProjectVisibility,
  type ConversationOrgPrefs,
} from '../../tokens/conversationOrgPrefs.js';
import type { ActivityIndicatorVariant } from '../../tokens/activityIndicator.js';
import type { FontPreferences } from '../../tokens/fontPreferences.js';
import { ProvidersAdminPanel } from '../settings/ProvidersAdminPanel.js';
import { UpdatePanel } from '../settings/UpdatePanel.js';
import { CreateProjectDialog } from '../settings/CreateProjectDialog.js';
import { GatewaySettingsPanel, type GatewayFormBinding } from '../settings/GatewaySettingsPanel.js';
import { SettingsGatewayScopeBar } from '../settings/SettingsGatewayScopeBar.js';
import {
  hasPendingAppUpdate,
  isSelectedSettingsGatewayConnected,
  type AppUpdateSnapshot,
  type GatewayDraft,
  type SettingsActions,
  type SettingsSnapshot,
} from '../settings/settingsModel.js';
import type { MobileAppearancePreference, MobileSettingsSubpage } from './mobileShellModel.js';
import {
  MobileFloatingBackBar,
  MobileMenuCard,
  MobileMenuGroup,
  MobileMenuRow,
} from './MobileMenuPrimitives.js';

export interface MobileSettingsPageProps {
  open: boolean;
  subpage: MobileSettingsSubpage;
  appearancePref: MobileAppearancePreference;
  snapshot: SettingsSnapshot;
  onClose: () => void;
  onSelectSubpage: (subpage: MobileSettingsSubpage) => void;
  onSetAppearancePreference: (pref: MobileAppearancePreference) => void;
  onSetConversationOrgPrefs?: (patch: Partial<ConversationOrgPrefs>) => void;
  onNestedBackStateChange?: (backHandler: (() => void) | null) => void;
  settingsActions: SettingsActions;
}

const MOBILE_SKIN_LABEL_KEY: Record<
  MobileAppearancePreference,
  'mobile.settings.skinDark' | 'mobile.settings.skinLight' | 'mobile.settings.skinSystem'
> = {
  dark: 'mobile.settings.skinDark',
  light: 'mobile.settings.skinLight',
  system: 'mobile.settings.skinSystem',
};

const MOBILE_SKIN_OPTIONS: ReadonlyArray<{
  id: MobileAppearancePreference;
  labelKey: 'mobile.settings.skinDark' | 'mobile.settings.skinLight' | 'mobile.settings.skinSystem';
}> = [
  { id: 'dark', labelKey: MOBILE_SKIN_LABEL_KEY.dark },
  { id: 'light', labelKey: MOBILE_SKIN_LABEL_KEY.light },
  { id: 'system', labelKey: MOBILE_SKIN_LABEL_KEY.system },
];

const FONT_SIZE_OPTIONS: ReadonlyArray<{
  id: FontPreferences['sizeScale'];
  labelKey: 'settings.sizeSmall' | 'settings.sizeMedium' | 'settings.sizeLarge';
}> = [
  { id: 'small', labelKey: 'settings.sizeSmall' },
  { id: 'medium', labelKey: 'settings.sizeMedium' },
  { id: 'large', labelKey: 'settings.sizeLarge' },
];

const MOBILE_ACTIVITY_OPTIONS: ReadonlyArray<{
  id: ActivityIndicatorVariant;
  labelKey: I18nKey;
}> = [
  { id: 'surf-ribbon', labelKey: 'settings.activitySurfRibbon' },
  { id: 'torus-mesh', labelKey: 'settings.activityTorusMesh' },
  { id: 'mobius-band', labelKey: 'settings.activityMobiusBand' },
];

const SUBPAGE_TITLE_KEY: Record<Exclude<MobileSettingsSubpage, null>, I18nKey> = {
  general: 'mobile.settings.sectionGeneral',
  appearance: 'mobile.settings.rowAppearance',
  projects: 'mobile.settings.rowProjects',
  gateway: 'mobile.settings.rowGateway',
  cloud: 'mobile.settings.rowGateway',
  providers: 'mobile.settings.rowProviders',
  about: 'mobile.settings.rowAbout',
};

export function MobileSettingsPage({
  open,
  subpage,
  appearancePref,
  snapshot,
  onClose,
  onSelectSubpage,
  onSetAppearancePreference,
  onSetConversationOrgPrefs,
  settingsActions,
  onNestedBackStateChange,
}: MobileSettingsPageProps): React.ReactElement {
  const [urlDraft, setUrlDraft] = React.useState(snapshot.gateway.url);
  const [userDraft, setUserDraft] = React.useState(snapshot.gateway.username);
  const [passDraft, setPassDraft] = React.useState('');
  const [createProjectOpen, setCreateProjectOpen] = React.useState(false);
  const [projectError, setProjectError] = React.useState<string | null>(null);
  const [projectBusy, setProjectBusy] = React.useState(false);
  const [editingProjectId, setEditingProjectId] = React.useState<string | null>(null);
  const [editingProjectName, setEditingProjectName] = React.useState('');
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = React.useState<string | null>(null);
  const [testedGatewayDraft, setTestedGatewayDraft] = React.useState<GatewayDraft | null>(null);
  const [nestedNav, setNestedNav] = React.useState<{ title: string; onBack: () => void } | null>(null);
  const [showTelemetryRecent, setShowTelemetryRecent] = React.useState(false);

  React.useEffect(() => {
    if (!open || (subpage !== 'gateway' && subpage !== 'cloud')) {
      setNestedNav(null);
    }
  }, [open, subpage]);

  React.useEffect(() => {
    if (!open || (subpage !== 'gateway' && subpage !== 'cloud') || !nestedNav) {
      onNestedBackStateChange?.(null);
      return;
    }
    onNestedBackStateChange?.(nestedNav.onBack);
    return () => {
      onNestedBackStateChange?.(null);
    };
  }, [open, subpage, nestedNav, onNestedBackStateChange]);

  const gatewayNestedNav = React.useMemo(
    () => ({ onNestedNavChange: setNestedNav }),
    [],
  );

  React.useEffect(() => {
    setUrlDraft(snapshot.gateway.url);
    setUserDraft(snapshot.gateway.username);
    setTestedGatewayDraft(null);
  }, [snapshot.gateway.url, snapshot.gateway.username]);

  const gatewayForm: GatewayFormBinding = {
    draft: {
      url: urlDraft,
      username: userDraft,
      password: passDraft,
      profileName: 'default',
    },
    onDraftChange: (next) => {
      setUrlDraft(next.url);
      setUserDraft(next.username);
      setPassDraft(next.password);
    },
    testedDraft: testedGatewayDraft,
    onTested: setTestedGatewayDraft,
  };

  const selectedGwConnected = isSelectedSettingsGatewayConnected(snapshot);
  const statusText =
    snapshot.gateway.status === 'connected'
      ? t('mobile.settings.statusConnected')
      : snapshot.gateway.status === 'connecting'
        ? t('mobile.settings.statusConnecting')
        : t('mobile.settings.statusDisconnected');

  const providersCount = snapshot.providerViews.status === 'ready' ? snapshot.providerViews.data.length : 0;
  const activeProjects =
    snapshot.projects?.status === 'ready' ? snapshot.projects.data.filter((p) => !p.archived) : [];
  const projectsSummary =
    snapshot.projects?.status === 'ready'
      ? t('mobile.settings.projectsCount', { count: String(activeProjects.length) })
      : undefined;
  const orgPrefs = snapshot.orgPrefs ?? DEFAULT_CONVERSATION_ORG_PREFS;
  const updateOrgPrefs = (patch: Partial<ConversationOrgPrefs>): void => {
    if (onSetConversationOrgPrefs) {
      onSetConversationOrgPrefs(patch);
    } else {
      settingsActions.onConversationOrgPrefsChange?.(patch);
    }
  };

  const generalSummary = snapshot.locale === 'en' ? t('mobile.settings.langEn') : t('mobile.settings.langZh');
  const appearanceSummary = t(MOBILE_SKIN_LABEL_KEY[appearancePref]);
  const relayAccount = snapshot.relayAccount;
  const gatewaySummary =
    relayAccount?.status === 'signed_in' && relayAccount.email
      ? `${statusText} · ${relayAccount.email}`
      : statusText;

  const resolveAboutUpdateBadge = (appUpdate?: AppUpdateSnapshot): string | undefined => {
    if (!hasPendingAppUpdate(appUpdate) || !appUpdate) return undefined;
    const latest = appUpdate.latestVersion?.trim();
    if (appUpdate.status === 'downloading') {
      return t('mobile.settings.aboutUpdateDownloading', { percent: String(appUpdate.downloadPercent ?? 0) });
    }
    if (appUpdate.status === 'downloaded') {
      return latest
        ? t('mobile.settings.aboutUpdateReady', { version: latest })
        : t('mobile.settings.aboutUpdateReadyGeneric');
    }
    return latest
      ? t('mobile.settings.aboutUpdateNew', { version: latest })
      : t('mobile.settings.aboutUpdateAvailable');
  };

  const renderRootMenu = (): React.ReactElement => {
    const aboutUpdateBadge = resolveAboutUpdateBadge(snapshot.appUpdate);
    return (
      <>
      <MobileMenuGroup title={t('mobile.settings.groupSystem')}>
        <MobileMenuCard>
          <MobileMenuRow
            icon={<SlidersHorizontal size={18} strokeWidth={1.85} />}
            title={t('mobile.settings.rowGeneral')}
            summary={generalSummary}
            testId="mobile-settings-row-general"
            onClick={() => onSelectSubpage('general')}
          />
          <MobileMenuRow
            icon={<Palette size={18} strokeWidth={1.85} />}
            title={t('mobile.settings.rowAppearance')}
            summary={appearanceSummary}
            testId="mobile-settings-row-appearance"
            onClick={() => onSelectSubpage('appearance')}
          />
          <MobileMenuRow
            icon={<Folder size={18} strokeWidth={1.85} />}
            title={t('mobile.settings.rowProjects')}
            summary={projectsSummary}
            testId="mobile-settings-row-projects"
            onClick={() => onSelectSubpage('projects')}
          />
        </MobileMenuCard>
      </MobileMenuGroup>

      <MobileMenuGroup title={t('mobile.settings.groupConnectivity')}>
        <MobileMenuCard>
          <MobileMenuRow
            icon={<Plug size={18} strokeWidth={1.85} />}
            title={t('mobile.settings.rowGateway')}
            summary={gatewaySummary}
            testId="mobile-settings-row-gateway"
            onClick={() => onSelectSubpage('gateway')}
          />
          <MobileMenuRow
            icon={<KeyRound size={18} strokeWidth={1.85} />}
            title={t('mobile.settings.rowProviders')}
            summary={providersCount > 0 ? t('mobile.settings.providersCount', { count: providersCount }) : undefined}
            testId="mobile-settings-row-providers"
            onClick={() => onSelectSubpage('providers')}
          />
        </MobileMenuCard>
      </MobileMenuGroup>

      <MobileMenuGroup title={t('mobile.settings.groupAdvanced')}>
        <MobileMenuCard>
          <MobileMenuRow
            icon={<Info size={18} strokeWidth={1.85} />}
            title={t('mobile.settings.rowAbout')}
            badge={aboutUpdateBadge}
            badgeTone={aboutUpdateBadge ? 'info' : undefined}
            badgeDot={Boolean(aboutUpdateBadge)}
            badgeTestId={aboutUpdateBadge ? 'mobile-settings-about-update-badge' : undefined}
            summary={aboutUpdateBadge ? undefined : snapshot.appVersion ? `v${snapshot.appVersion}` : undefined}
            testId="mobile-settings-row-about"
            onClick={() => onSelectSubpage('about')}
          />
        </MobileMenuCard>
      </MobileMenuGroup>
    </>
    );
  };

  const renderGeneralSubpage = (): React.ReactElement => (
    <>
      <section className="m-settings-group">
        <h2 className="m-settings-group__title">{t('mobile.settings.language')}</h2>
        <div className="m-settings-card">
          <div className="m-settings-kv-row">
            <span className="m-settings-kv-row__label">{t('mobile.settings.language')}</span>
            <div className="m-settings-lang-pills">
              <button
                type="button"
                className="m-settings-chip-btn"
                data-active={snapshot.locale === 'zh' ? 'true' : 'false'}
                onClick={() => settingsActions.onLocaleChange('zh')}
              >
                {t('mobile.settings.langZh')}
              </button>
              <button
                type="button"
                className="m-settings-chip-btn"
                data-active={snapshot.locale === 'en' ? 'true' : 'false'}
                onClick={() => settingsActions.onLocaleChange('en')}
              >
                {t('mobile.settings.langEn')}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="m-settings-group">
        <h2 className="m-settings-group__title">{t('mobile.settings.orgGroup')}</h2>
        <div className="m-settings-card">
          <div className="m-settings-kv-row">
            <span className="m-settings-kv-row__label">{t('mobile.settings.showDoneSection')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={orgPrefs.showDoneSection}
              data-state={orgPrefs.showDoneSection ? 'checked' : 'unchecked'}
              aria-label={t('mobile.settings.showDoneSection')}
              data-testid="mobile-org-show-done-switch"
              className="m-toggle-switch"
              onClick={() => updateOrgPrefs({ showDoneSection: !orgPrefs.showDoneSection })}
            >
              <span className="m-toggle-switch__thumb" />
            </button>
          </div>
          <div className="m-settings-kv-row">
            <span className="m-settings-kv-row__label">{t('mobile.settings.autoReopenOnSend')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={orgPrefs.autoReopenOnSend}
              data-state={orgPrefs.autoReopenOnSend ? 'checked' : 'unchecked'}
              aria-label={t('mobile.settings.autoReopenOnSend')}
              data-testid="mobile-org-auto-reopen-switch"
              className="m-toggle-switch"
              onClick={() => updateOrgPrefs({ autoReopenOnSend: !orgPrefs.autoReopenOnSend })}
            >
              <span className="m-toggle-switch__thumb" />
            </button>
          </div>
          <div className="m-settings-kv-row">
            <span className="m-settings-kv-row__label">{t('mobile.settings.showGatewayBadge')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={orgPrefs.showGatewayBadge}
              data-state={orgPrefs.showGatewayBadge ? 'checked' : 'unchecked'}
              aria-label={t('mobile.settings.showGatewayBadge')}
              data-testid="mobile-org-show-gateway-badge-switch"
              className="m-toggle-switch"
              onClick={() => updateOrgPrefs({ showGatewayBadge: !orgPrefs.showGatewayBadge })}
            >
              <span className="m-toggle-switch__thumb" />
            </button>
          </div>
          <div className="m-settings-kv-row">
            <span className="m-settings-kv-row__label">{t('mobile.settings.showRowSubtitle')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={orgPrefs.showRowSubtitle}
              data-state={orgPrefs.showRowSubtitle ? 'checked' : 'unchecked'}
              aria-label={t('mobile.settings.showRowSubtitle')}
              data-testid="mobile-org-show-row-subtitle-switch"
              className="m-toggle-switch"
              onClick={() => updateOrgPrefs({ showRowSubtitle: !orgPrefs.showRowSubtitle })}
            >
              <span className="m-toggle-switch__thumb" />
            </button>
          </div>
        </div>
      </section>

      {snapshot.telemetry || settingsActions.onTelemetryToggle ? (
        <section className="m-settings-group">
          <h2 className="m-settings-group__title">{t('settings.privacyTitle')}</h2>
          <div className="m-settings-card">
            <div className="m-settings-kv-row">
              <div>
                <div className="m-settings-kv-row__label">{t('settings.privacyToggleLabel')}</div>
                <div className="m-settings-kv-row__sub">
                  {t('settings.privacyToggleHint')}
                  {snapshot.telemetry?.anonIdShort ? ` (ID: ${snapshot.telemetry.anonIdShort})` : ''}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(snapshot.telemetry?.enabled)}
                data-state={snapshot.telemetry?.enabled ? 'checked' : 'unchecked'}
                aria-label={t('settings.privacyToggleLabel')}
                data-testid="mobile-telemetry-opt-in-switch"
                className="m-toggle-switch"
                onClick={() => settingsActions.onTelemetryToggle?.(!snapshot.telemetry?.enabled)}
              >
                <span className="m-toggle-switch__thumb" />
              </button>
            </div>
            <button
              type="button"
              data-testid="mobile-telemetry-recent-btn"
              className="m-settings-nav-row"
              onClick={() => setShowTelemetryRecent((v) => !v)}
            >
              <span className="m-settings-nav-row__label">{t('settings.privacyRecentBtn')}</span>
            </button>
            {showTelemetryRecent ? (
              <div className="border-t border-border-subtle p-3">
                {snapshot.telemetry?.recentSummaries && snapshot.telemetry.recentSummaries.length > 0 ? (
                  <pre
                    data-testid="mobile-telemetry-recent-pre"
                    className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-code text-aux text-muted-foreground"
                  >
                    {JSON.stringify(snapshot.telemetry.recentSummaries, null, 2)}
                  </pre>
                ) : (
                  <p className="text-caption text-muted-foreground">{t('settings.privacyRecentEmpty')}</p>
                )}
              </div>
            ) : null}
            {settingsActions.onTelemetryResetAnonId ? (
              <button
                type="button"
                data-testid="mobile-telemetry-reset-id-btn"
                className="m-settings-nav-row"
                onClick={() => settingsActions.onTelemetryResetAnonId?.()}
              >
                <span className="m-settings-nav-row__label">{t('settings.privacyResetIdBtn')}</span>
              </button>
            ) : null}
            {settingsActions.onExportDiagnostics ? (
              <button
                type="button"
                data-testid="mobile-telemetry-export-btn"
                className="m-settings-nav-row"
                onClick={() => settingsActions.onExportDiagnostics?.()}
              >
                <span className="m-settings-nav-row__label">{t('settings.privacyExportBtn')}</span>
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
    </>
  );

  const renderAppearanceSubpage = (): React.ReactElement => (
    <>
      <section className="m-settings-group">
        <h2 className="m-settings-group__title">{t('mobile.settings.skinGroup')}</h2>
        <div className="m-settings-card">
          <div className="m-settings-seg-row" role="radiogroup" aria-label={t('mobile.settings.skinGroup')}>
            {MOBILE_SKIN_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={appearancePref === opt.id}
                data-appearance-opt={opt.id}
                className="m-settings-seg-btn"
                data-active={appearancePref === opt.id ? 'true' : 'false'}
                onClick={() => onSetAppearancePreference(opt.id)}
              >
                {t(opt.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="m-settings-group">
        <h2 className="m-settings-group__title">{t('mobile.settings.fontSizeGroup')}</h2>
        <div className="m-settings-card">
          <div className="m-settings-seg-row" role="radiogroup" aria-label={t('mobile.settings.fontSizeGroup')}>
            {FONT_SIZE_OPTIONS.map((opt) => {
              const active = snapshot.fontPrefs.sizeScale === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className="m-settings-seg-btn"
                  data-active={active ? 'true' : 'false'}
                  onClick={() =>
                    settingsActions.onFontPrefsChange({
                      ...snapshot.fontPrefs,
                      sizeScale: opt.id,
                    })
                  }
                >
                  {t(opt.labelKey)}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="m-settings-group">
        <h2 className="m-settings-group__title">{t('mobile.settings.activityGroup')}</h2>
        <div className="m-settings-card">
          <div className="m-bot-filter-pills">
            {MOBILE_ACTIVITY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="m-settings-chip-btn"
                data-active={snapshot.activityVariant === opt.id ? 'true' : 'false'}
                onClick={() => settingsActions.onActivityVariantChange(opt.id)}
              >
                {t(opt.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </section>
    </>
  );

  const handleRenameProject = async (projectId: string): Promise<void> => {
    if (!settingsActions.onUpdateProject || projectBusy || snapshot.gateway.status !== 'connected') {
      return;
    }
    const cleanName = editingProjectName.trim();
    if (!cleanName) {
      setProjectError(t('settings.projectsValidationEmpty'));
      return;
    }
    setProjectBusy(true);
    setProjectError(null);
    try {
      const result = await settingsActions.onUpdateProject(projectId, { name: cleanName });
      if (result.ok) {
        setEditingProjectId(null);
        setEditingProjectName('');
      } else {
        setProjectError(result.message || t('settings.loadFailed'));
      }
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : String(error));
    } finally {
      setProjectBusy(false);
    }
  };

  const handleDeleteProject = async (projectId: string): Promise<void> => {
    if (!settingsActions.onDeleteProject || projectBusy || snapshot.gateway.status !== 'connected') {
      return;
    }
    setProjectBusy(true);
    setProjectError(null);
    try {
      const result = await settingsActions.onDeleteProject(projectId);
      if (result.ok) {
        setConfirmDeleteProjectId(null);
      } else {
        setProjectError(result.message || t('settings.loadFailed'));
      }
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : String(error));
    } finally {
      setProjectBusy(false);
    }
  };

  const wrapScope = (node: React.ReactNode): React.ReactElement => (
    <SettingsGatewayScopeBar
      gateways={snapshot.gateways}
      selectedGatewayId={snapshot.selectedGatewayId}
      onSelectGateway={settingsActions.onSelectSettingsGateway}
      onConnectGateway={settingsActions.onConnectGatewayInstance}
      onToggleGatewayEnabled={settingsActions.onToggleGatewayEnabled}
      onOpenGatewaySettings={() => onSelectSubpage('gateway')}
    >
      {node}
    </SettingsGatewayScopeBar>
  );

  const renderProjectsSubpage = (): React.ReactElement => {
    const isConnected = selectedGwConnected;
    const projectsState = snapshot.projects;
    const confirmingProject = activeProjects.find((p) => p.id === confirmDeleteProjectId);
    return wrapScope(
      <div className="flux-settings m-settings-embedded-panel m-settings-projects" data-testid="mobile-settings-projects">
        <section className="m-settings-group">
          <div className="m-settings-group__header">
            <h2 className="m-settings-group__title">{t('mobile.settings.projectsGroup')}</h2>
            <div className="flex items-center gap-2">
              {settingsActions.onRefreshProjects ? (
                <button
                  type="button"
                  className="m-bot-action-pill"
                  disabled={snapshot.busy || !isConnected}
                  onClick={settingsActions.onRefreshProjects}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  <span>{t('mobile.settings.refreshBtn')}</span>
                </button>
              ) : null}
              {settingsActions.onCreateProject ? (
                <button
                  type="button"
                  className="m-bot-action-pill"
                  disabled={snapshot.busy || !isConnected}
                  data-testid="mobile-projects-open-create-btn"
                  onClick={() => setCreateProjectOpen(true)}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{t('settings.projectsCreateTitle')}</span>
                </button>
              ) : null}
            </div>
          </div>

          {!isConnected ? (
            <div className="m-bot-subpage__empty">{t('settings.projectsOfflineHint')}</div>
          ) : projectsState?.status === 'loading' ? (
            <div className="m-bot-subpage__empty">{t('settings.loading')}</div>
          ) : projectsState?.status === 'error' ? (
            <div className="m-settings-card">
              <div className="m-settings-test-msg" data-ok="false">
                {projectsState.message || t('settings.loadFailed')}
              </div>
            </div>
          ) : activeProjects.length === 0 ? (
            <div className="m-bot-subpage__empty">{t('mobile.settings.projectsEmpty')}</div>
          ) : (
            <MobileMenuCard>
              {activeProjects.map((proj) => (
                <div key={proj.id} className="m-bot-cap-row" data-mobile-project-id={proj.id}>
                  <div className="m-bot-cap-row__main">
                    {editingProjectId === proj.id ? (
                      <input
                        type="text"
                        className="m-matte-input"
                        value={editingProjectName}
                        disabled={projectBusy}
                        placeholder={t('settings.projectsRenamePlaceholder')}
                        aria-label={t('settings.projectsRenamePlaceholder')}
                        data-testid="mobile-project-rename-input"
                        onChange={(e) => {
                          setEditingProjectName(e.currentTarget.value);
                          setProjectError(null);
                        }}
                      />
                    ) : (
                      <span className="m-bot-cap-row__title">{proj.name}</span>
                    )}
                    <span className="m-bot-cap-row__desc">{proj.path}</span>
                    {(proj.boardSlug || (proj.additionalFolders && proj.additionalFolders.length > 0)) ? (
                      <div className="m-project-meta-badges">
                        {proj.boardSlug ? (
                          <span className="m-project-meta-pill">
                            {t('settings.projectsBoardBadge', { slug: proj.boardSlug })}
                          </span>
                        ) : null}
                        {proj.additionalFolders && proj.additionalFolders.length > 0 ? (
                          <span className="m-project-meta-pill">
                            {t('settings.projectsExtraFolders', { count: proj.additionalFolders.length })}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {editingProjectId === proj.id ? (
                    <div className="m-bot-cap-row__right">
                      <button
                        type="button"
                        className="m-bot-action-pill"
                        disabled={projectBusy || !editingProjectName.trim()}
                        aria-label={t('common.confirm')}
                        data-testid="mobile-project-rename-confirm"
                        onClick={() => void handleRenameProject(proj.id)}
                      >
                        <Check size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="m-bot-action-pill"
                        disabled={projectBusy}
                        aria-label={t('common.cancel')}
                        onClick={() => {
                          setEditingProjectId(null);
                          setEditingProjectName('');
                        }}
                      >
                        <X size={15} aria-hidden="true" />
                      </button>
                    </div>
                  ) : confirmDeleteProjectId === proj.id ? (
                    <div className="m-bot-cap-row__right">
                      <button
                        type="button"
                        className="m-bot-action-pill m-bot-action-pill--danger"
                        disabled={projectBusy}
                        onClick={() => void handleDeleteProject(proj.id)}
                      >
                        {t('common.confirm')}
                      </button>
                      <button
                        type="button"
                        className="m-bot-action-pill"
                        disabled={projectBusy}
                        onClick={() => setConfirmDeleteProjectId(null)}
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  ) : (
                    <div className="m-bot-cap-row__right">
                      {onSetConversationOrgPrefs || settingsActions.onConversationOrgPrefsChange
                        ? (() => {
                            const projectVisible = !isProjectHidden(orgPrefs, proj.id);
                            return (
                              <button
                                type="button"
                                role="switch"
                                aria-checked={projectVisible}
                                data-state={projectVisible ? 'checked' : 'unchecked'}
                                aria-label={t('settings.projectsShowInRailLabel', { name: proj.name })}
                                data-mobile-project-visible={proj.id}
                                className="m-toggle-switch"
                                onClick={() => {
                                  const nextPrefs = setProjectVisibility(orgPrefs, proj.id, !projectVisible);
                                  updateOrgPrefs({ hiddenProjectIds: nextPrefs.hiddenProjectIds });
                                }}
                              >
                                <span className="m-toggle-switch__thumb" />
                              </button>
                            );
                          })()
                        : null}
                      {settingsActions.onUpdateProject ? (
                        <button
                          type="button"
                          className="m-icon-btn"
                          aria-label={t('mobile.settings.projectsRename')}
                          disabled={projectBusy || !isConnected}
                          data-mobile-project-rename={proj.id}
                          onClick={() => {
                            setConfirmDeleteProjectId(null);
                            setEditingProjectId(proj.id);
                            setEditingProjectName(proj.name);
                          }}
                        >
                          <Pencil size={15} />
                        </button>
                      ) : null}
                      {settingsActions.onDeleteProject ? (
                        <button
                          type="button"
                          className="m-icon-btn"
                          aria-label={t('mobile.settings.projectsDelete')}
                          disabled={projectBusy || !isConnected}
                          onClick={() => {
                            setEditingProjectId(null);
                            setConfirmDeleteProjectId(proj.id);
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>
              ))}
            </MobileMenuCard>
          )}
          {confirmingProject ? (
            <div role="alert" className="m-settings-delete-confirm" data-testid="mobile-project-delete-confirm">
              {t('settings.projectsDeleteConfirm', { name: confirmingProject.name })}
            </div>
          ) : null}
        </section>

        {settingsActions.onCreateProject ? (
          <CreateProjectDialog
            open={createProjectOpen}
            variant="mobile"
            isConnected={isConnected}
            submitTestId="mobile-projects-add-submit"
            onClose={() => setCreateProjectOpen(false)}
            onCreateProject={settingsActions.onCreateProject}
            onBrowseProjectDirectory={settingsActions.onBrowseProjectDirectory}
            onCreateProjectDirectory={settingsActions.onCreateProjectDirectory}
            onRenameProjectDirectory={settingsActions.onRenameProjectDirectory}
          />
        ) : null}
      </div>
    );
  };

  const renderGatewaySubpage = (): React.ReactElement => (
    <div className="flux-settings m-settings-embedded-panel" data-testid="mobile-settings-gateway">
      <GatewaySettingsPanel
        snapshot={snapshot}
        actions={settingsActions}
        gateway={gatewayForm}
        mobileShell={gatewayNestedNav}
      />
    </div>
  );

  const renderProvidersSubpage = (): React.ReactElement =>
    wrapScope(
      <div className="flux-settings m-settings-embedded-panel" data-testid="mobile-settings-providers">
        <ProvidersAdminPanel snapshot={snapshot} actions={settingsActions} />
      </div>,
    );

  const renderAboutSubpage = (): React.ReactElement => (
    <section className="m-settings-group">
      <div className="m-settings-card">
        <div className="m-settings-kv-row">
          <span className="m-settings-kv-row__label">{t('mobile.settings.version')}</span>
          <span className="m-settings-kv-row__val">{snapshot.appVersion || t('settings.aboutVersionUnknown')}</span>
        </div>
        <div className="m-settings-kv-row">
          <span className="m-settings-kv-row__label">{t('mobile.settings.platform')}</span>
          <span className="m-settings-kv-row__val">{snapshot.platform}</span>
        </div>
        <div className="m-settings-kv-row">
          <span className="m-settings-kv-row__label">{t('mobile.settings.protocol')}</span>
          <span className="m-settings-kv-row__val">JSON-RPC 2.0</span>
        </div>
        {snapshot.gateway.status === 'connected' ? (
          <div className="m-settings-kv-row">
            <span className="m-settings-kv-row__label">{t('mobile.settings.latency')}</span>
            <span className="m-settings-kv-row__val">{snapshot.gateway.latencyMs} ms</span>
          </div>
        ) : null}
        <button
          type="button"
          className="m-settings-kv-row m-settings-kv-row--btn"
          data-testid="mobile-about-website"
          onClick={() => settingsActions.onOpenExternalUrl?.('https://www.hermesflux.com')}
        >
          <span className="m-settings-kv-row__label">{t('settings.aboutWebsite')}</span>
          <span className="m-settings-kv-row__val m-settings-kv-row__link-val">
            <span>www.hermesflux.com</span>
            <ExternalLink size={13} strokeWidth={1.85} aria-hidden="true" />
          </span>
        </button>
        <button
          type="button"
          className="m-settings-kv-row m-settings-kv-row--btn"
          data-testid="mobile-about-github"
          onClick={() => settingsActions.onOpenExternalUrl?.('https://github.com/heyhongbro/hermes-flux')}
        >
          <span className="m-settings-kv-row__label">{t('settings.aboutGithub')}</span>
          <span className="m-settings-kv-row__val m-settings-kv-row__link-val">
            <span>heyhongbro/hermes-flux</span>
            <ExternalLink size={13} strokeWidth={1.85} aria-hidden="true" />
          </span>
        </button>
      </div>
      {(settingsActions.onCheckForUpdates || (snapshot.appUpdate && snapshot.appUpdate.status !== 'idle')) ? (
        <div className="mt-3">
          <UpdatePanel update={snapshot.appUpdate} actions={settingsActions} />
        </div>
      ) : null}
    </section>
  );

  const renderContent = (): React.ReactElement => {
    switch (subpage) {
      case 'general':
        return renderGeneralSubpage();
      case 'appearance':
        return renderAppearanceSubpage();
      case 'projects':
        return renderProjectsSubpage();
      case 'gateway':
      case 'cloud':
        return renderGatewaySubpage();
      case 'providers':
        return renderProvidersSubpage();
      case 'about':
        return renderAboutSubpage();
      default:
        return renderRootMenu();
    }
  };

  const title = subpage ? t(SUBPAGE_TITLE_KEY[subpage]) : t('mobile.settings.title');

  const activeTitle = nestedNav?.title || title;

  return (
    <aside
      className="m-settings-page m-no-swipe"
      data-open={open ? 'true' : 'false'}
      data-subpage={subpage || 'root'}
      aria-hidden={!open}
      role="dialog"
      aria-label={activeTitle}
    >
      <MobileFloatingBackBar
        title={activeTitle}
        onBack={() => {
          if (nestedNav) {
            nestedNav.onBack();
          } else if (subpage !== null) {
            onSelectSubpage(null);
          } else {
            onClose();
          }
        }}
        backAriaLabel={t('mobile.settings.backAria')}
        backTestId="mobile-settings-back"
      />

      <div className="m-settings-page__scroll">{renderContent()}</div>
    </aside>
  );
}
