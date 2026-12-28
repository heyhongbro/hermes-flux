import * as React from 'react';
import { DirectoryTools, ProviderDirectory, ProviderMark, describeDetail, resolveProviderAvailabilityBadge, scopeLabel, type DirectoryTab } from './ProviderDirectory.js';
export { describeDetail } from './ProviderDirectory.js';
import { Badge } from '../primitives/Badge.js';
import { Switch } from '../primitives/Switch.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import type { FluxDensity } from '../../tokens/flux.js';
import { GatewaySwitcher } from '../patterns/GatewaySwitcher.js';
import { ArrowLeft, ChevronRight, Layers, Pencil, Plus, Trash2, User } from 'lucide-react';
import {
  beginAttachFlow,
  isAttachFlowBusy,
  normalizeEndpointId,
  planBindingToggle,
  reconcileAttachFlow,
  reduceAttachFlow,
  routeAttachFailure,
  shouldClearAttachFlow,
  shouldShowAttachStrip,
  type CustomEndpointRow,
  type ProviderAttachFlow,
  type ProviderView,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Surface } from '../primitives/Surface.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { AddProviderDialog } from './AddProviderDialog.js';
import { InlineStrip } from './InlineStrip.js';
import { LoadBoundary } from './LoadBoundary.js';
import { ModelPickerDialog } from './ModelPicker.js';
import {
  pickProviderViewsState,
  planAttachSettlement,
  shouldNotifyAttachDone,
} from './providerAttachOrchestration.js';
import { resolveEditProfiles } from './providerDialogLogic.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import { SwitchDefaultProviderDialog } from './SwitchDefaultProviderDialog.js';
import type {
  SettingsActionResult,
  SettingsActions,
  SettingsBotRow,
  SettingsSnapshot,
  ToggleProviderAgentResult,
} from './settingsModel.js';

/**
 * 自定义端点开关的操作分发。
 *
 * 【设计意图 (Why)】
 *   点击 `active`（当前默认）BOT 不能直接发关闭请求，必须路由到就地切换默认窗口（`onRequestSwitchDefault`）；
 *   点击未开启自定义端点须先经 `planBindingToggle` 走直通复用或补密钥流。抽成纯函数便于单测直接锁定。
 */
export function dispatchAgentBindingToggle(
  view: ProviderView,
  agent: ProviderView['agents'][number],
  nextChecked: boolean,
  handlers: {
    onRequestSwitchDefault?: (agent: ProviderView['agents'][number]) => void;
    onDirectAttach: (profile: string) => void;
    onRunToggle: (profile: string, checked: boolean) => void;
  },
): void {
  if (!nextChecked) {
    if (agent.state === 'active' && handlers.onRequestSwitchDefault) {
      handlers.onRequestSwitchDefault(agent);
      return;
    }
    handlers.onRunToggle(agent.profile, false);
    return;
  }
  const plan = planBindingToggle(view, agent.profile, true);
  if (plan.kind === 'attach') {
    handlers.onDirectAttach(agent.profile);
    return;
  }
  handlers.onRunToggle(agent.profile, true);
}

type Agent = ProviderView['agents'][number];
interface AccessActions {
  login: (agent: Agent) => void;
  select: (agent: Agent) => void;
  retry: () => void;
}

export function AgentBindingGrid({
  access,
  view,
  density = 'desktop',
  bots,
  busy,
  attachFlow,
  onToggle,
  onRequestSwitchDefault,
  onDirectAttach,
  onRetryAttachKey,
  onEditAttachKey,
  onCancelAttach,
}: {
  access?: AccessActions;
  view: ProviderView;
  density?: FluxDensity;
  bots: readonly SettingsBotRow[];
  busy: boolean;
  attachFlow: ProviderAttachFlow | null;
  onToggle: (profile: string, nextChecked: boolean, apiKey?: string) => Promise<ToggleProviderAgentResult>;
  onRequestSwitchDefault?: (agent: ProviderView['agents'][number]) => void;
  onDirectAttach: (profile: string) => void;
  onRetryAttachKey: () => void;
  onEditAttachKey: (draftKey: string) => void;
  onCancelAttach: () => void;
}): React.ReactElement {
  const [pendingProfile, setPendingProfile] = React.useState('');
  const [error, setError] = React.useState('');

  const run = async (profile: string, nextChecked: boolean, apiKey?: string): Promise<void> => {
    setPendingProfile(profile);
    setError('');
    const result = await onToggle(profile, nextChecked, apiKey);
    setPendingProfile('');
    if (!result.ok) {
      setError(result.message || '');
    }
  };

  const change = (agent: ProviderView['agents'][number], nextChecked: boolean): void => {
    setError('');
    dispatchAgentBindingToggle(view, agent, nextChecked, {
      onRequestSwitchDefault,
      onDirectAttach,
      onRunToggle: (profile, checked) => {
        void run(profile, checked);
      },
    });
  };

  const attachBusy = attachFlow ? isAttachFlowBusy(attachFlow) : false;
  const showStrip = shouldShowAttachStrip(attachFlow);
  const targetBotName = attachFlow
    ? bots.find((bot) => bot.profile === attachFlow.profile)?.displayName
      || view.agents.find((agent) => agent.profile === attachFlow.profile)?.displayName
      || attachFlow.profile
    : '';
  const stripId = `attach-strip-${view.key.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  const stripTitleId = `${stripId}-title`;

  /**
   * 【规则】网关要求补充密钥时，首次展开时接管焦点并宣告原因；
   *   提交中或失败重绘不得抢走用户输入焦点。
   */
  const stripRef = React.useRef<HTMLDivElement | null>(null);
  const hadStrip = React.useRef(false);
  React.useEffect(() => {
    if (showStrip && !hadStrip.current) {
      stripRef.current?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled])')?.focus();
    }
    hadStrip.current = showStrip;
  }, [showStrip]);

  const keyForm = showStrip && attachFlow
    ? {
        draftKey: attachFlow.draftKey ?? '',
        error: attachFlow.phase === 'needs-key' ? attachFlow.error : undefined,
      }
    : null;

  return (
    <div className="flux-provider-bindings flex min-w-0 flex-col gap-2">
      <SettingsSectionHeading density={density} title={t('directory.access')} meta={scopeLabel(view)} />
      <div data-testid="provider-access" className="provider-group">
        {view.agents.map((agent) => {
          const bot = bots.find((item) => item.profile === agent.profile);
          const checked = agent.state === 'active' || agent.state === 'ready';
          const subscription = view.kind === 'subscription';
          const row = agent.subscription;
          const failed = agent.state === 'error';
          const canLogin = row?.flow === 'device_code' || row?.flow === 'pkce';
          const isAttachTarget = showStrip && attachFlow?.profile === agent.profile;
          const disabled = busy || Boolean(pendingProfile) || attachBusy;
          const status = failed ? t('settings.loadFailed') : subscription
            ? checked ? t(row?.inherited ? 'directory.inherited' : 'directory.signed')
              : !row ? t('settings.loginUnsupportedFlow') : canLogin ? t('directory.out') : t('settings.loginManual')
            : isAttachTarget ? t('settings.providerToggleNeedsKey', { profile: agent.displayName })
              : t(checked ? 'flow.assigned' : 'flow.unassigned');
          const Cell = subscription || (failed && access) ? 'div' : 'label';
          const label = [agent.displayName, view.name, agent.state === 'active' ? t('settings.providerBindingDefault') : status].join(' · ');
          return (
            <article key={agent.profile} data-agent-state={agent.state}>
              <Cell data-agent-profile={agent.profile} title={agent.displayName + ' · ' + view.name} className="provider-line">
              <span className="shrink-0" data-avatar-face="true" aria-hidden
                dangerouslySetInnerHTML={{ __html: renderBotAvatar(agent.profile, agent.displayName, bot?.avatar, 32, 'circle') }} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="truncate font-semibold">{agent.displayName}</strong>
                  {agent.state === 'active' && <Badge variant="secondary" size="status" data-bot-badge="default">{t('settings.agentDefault')}</Badge>}
                </div>
                {subscription || failed || isAttachTarget || agent.state === 'active' ? (
                  <div className="mt-1 truncate text-aux text-muted-foreground">
                    {!subscription && agent.state === 'active' && agent.detail ? presentModel(agent.detail, view.name).name : status}
                  </div>
                ) : <span className="sr-only">{status}</span>}
              </div>
              {failed && access ? <Button variant={density === 'mobile' ? 'outline' : 'ghost'} size="sm" density={density} disabled={disabled} onClick={access.retry}>
                {t('settings.retry')}
              </Button> : !subscription ? (
                <Switch density={density} aria-label={label}
                  aria-expanded={isAttachTarget || undefined} aria-controls={isAttachTarget ? stripId : undefined}
                  checked={checked} disabled={disabled || failed} onCheckedChange={next => change(agent,next)} />
              ) : access && checked && (agent.models ?? view.models).length ? (
                <Button density={density} variant={density === 'mobile' ? 'outline' : 'ghost'} size="sm" disabled={disabled}
                  data-testid={`provider-select-${agent.profile}`} aria-label={t('directory.setFor',{bot:agent.displayName})}
                  onClick={() => access.select(agent)}>{t('flow.models')}</Button>
              ) : access && !checked && canLogin ? (
                <Button density={density} variant="outline" size="sm" disabled={disabled}
                  data-testid={`provider-login-${agent.profile}`} aria-label={t('directory.target',{bot:agent.displayName})}
                  onClick={() => access.login(agent)}>{t('settings.providerLogin')}</Button>
              ) : access && !checked && row ? (
                <Button density={density} variant="ghost" size="sm" disabled={disabled}
                  onClick={() => access.login(agent)}>{t('settings.loginManual')}</Button>
              ) : checked && !(agent.models ?? view.models).length ? <span className="text-caption">{t('settings.providerNoModels')}</span> : null}
              {failed && <span className="sr-only">{agent.detail}</span>}
              </Cell>
            </article>
          );
        })}
      </div>

      {view.agents
        .filter((agent) => agent.state === 'error')
        .map((agent) => (
          <p key={agent.profile} className="text-caption text-destructive" role="alert">
            {agent.displayName} · {agent.detail || t('settings.providerToggleBlockedError', { profile: agent.displayName })}
          </p>
        ))}

      {showStrip && attachFlow && keyForm ? (
        <div ref={stripRef} data-attach-phase={attachFlow.phase} data-attach-profile={attachFlow.profile}>
          <InlineStrip
            id={stripId}
            titleId={stripTitleId}
            busy={attachBusy}
            surface="nested"
            title={t('settings.providerAttachNeedsKey', { provider: view.name, bot: targetBotName })}
            hint={
              attachFlow.phase === 'submitting'
                ? t('settings.providerAttachSubmitting')
                : t('settings.providerAttachNeedsKeyHint')
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                density={density}
                type="password"
                autoComplete="off"
                data-testid="provider-attach-key-input"
                aria-label={t('settings.customEndpointKey')}
                value={keyForm.draftKey}
                disabled={attachBusy}
                onChange={(event) => onEditAttachKey(event.target.value)}
                size="xs"
                className="w-56 font-code"
              />
              <Button
                density={density}
                size="xs"
                type="button"
                data-testid="provider-attach-save-btn"
                disabled={!keyForm.draftKey.trim() || busy || attachBusy}
                onClick={onRetryAttachKey}
              >
                {t('settings.providerAttachSaveAndEnable')}
              </Button>
              <Button
                density={density}
                variant="ghost"
                size="xs"
                type="button"
                data-testid="provider-attach-cancel-btn"
                onClick={onCancelAttach}
              >
                {/* 提交中只作废本地令牌，网关写入照常完成，因此文案是「收起」而非「取消」。 */}
                {attachBusy ? t('settings.providerAttachDismiss') : t('settings.cancel')}
              </Button>
            </div>
            {keyForm.error ? (
              <p className="text-caption text-destructive" role="alert">
                {keyForm.error}
              </p>
            ) : null}
          </InlineStrip>
        </div>
      ) : null}

      {error ? (
        <p className="text-caption text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * 详情页复用提供方标识与模型入口。BOT 操作按凭据类型区分。
 */
export function ProviderRow({
  access,
  view,
  busy,
  pending,
  error,
  bots,
  attachFlow,
  modelsOpensDialog = false,
  hideInlineEdit = false,
  rowDensity,
  onToggleAgent,
  onRequestSwitchDefault,
  onDirectAttach,
  onRetryAttachKey,
  onEditAttachKey,
  onCancelAttach,
  onViewModels,
  onEdit,
  onDelete,
  onLogout,
}: {
  access?: AccessActions;
  view: ProviderView;
  busy: boolean;
  pending: boolean;
  error: string;
  bots: readonly SettingsBotRow[];
  attachFlow: ProviderAttachFlow | null;
  modelsOpensDialog?: boolean;
  hideInlineEdit?: boolean;
  rowDensity?: FluxDensity;
  onToggleAgent: (profile: string, nextChecked: boolean, apiKey?: string) => Promise<ToggleProviderAgentResult>;
  onRequestSwitchDefault: (agent: ProviderView['agents'][number]) => void;
  onDirectAttach: (profile: string) => void;
  onRetryAttachKey: () => void;
  onEditAttachKey: (draftKey: string) => void;
  onCancelAttach: () => void;
  onViewModels: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onLogout: () => void;
}): React.ReactElement {
  const density = rowDensity ?? (modelsOpensDialog ? 'desktop' : 'mobile');
  const isSubscription = view.kind === 'subscription';
  const detail = !isSubscription && /^https?:\/\//i.test(view.detail) && URL.canParse(view.detail)
    ? new URL(view.detail).origin : describeDetail(view);
  const hasActive = view.agents.some((agent) => agent.state === 'active');
  const usable = view.availability === 'active' || view.availability === 'ready';
  const badge = resolveProviderAvailabilityBadge(view.availability);
  const summary = view.models.slice(0,2).map(id => presentModel(id,view.name).name).join(' · ');

  if (density === 'mobile') {
    const canManageLogout = isSubscription && (view.logoutProfiles?.length !== 0 || Boolean(view.manualHint));
    return (
      <Surface level="flat" padding="none" bordered={false} specular={false}
        className="flux-provider-row flex flex-col gap-4" data-density="mobile" data-provider-key={view.key}>
        <div className="provider-surface-card flex min-w-0 items-center gap-3 px-4 py-3">
          <ProviderMark view={view} showDot={false} />
          <div className="min-w-0 flex-1">
            <span className="sr-only">{view.name}</span>
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-section font-semibold">{t(isSubscription ? 'directory.subscriptions' : 'directory.custom')}</strong>
              <Badge variant={badge.variant} size="status">{badge.label}</Badge>
            </div>
            {detail && <div className="mt-1 truncate text-aux text-muted-foreground">{detail}</div>}
          </div>
          {!isSubscription && !hideInlineEdit && (
            <Button density="mobile" type="button" variant="ghost" size="icon-sm"
              data-testid={`provider-row-edit-${view.id}`} aria-label={t('settings.providerEdit')}
              disabled={busy || pending} onClick={onEdit}><Pencil size={18} aria-hidden /></Button>
          )}
        </div>

        <AgentBindingGrid access={access}
          density="mobile"
          view={view}
          bots={bots}
          busy={busy || pending}
          attachFlow={attachFlow}
          onToggle={onToggleAgent}
          onRequestSwitchDefault={onRequestSwitchDefault}
          onDirectAttach={onDirectAttach}
          onRetryAttachKey={onRetryAttachKey}
          onEditAttachKey={onEditAttachKey}
          onCancelAttach={onCancelAttach}
        />

        <div className="provider-group">
          <button type="button" className="provider-line hover:bg-card-hover" data-density="mobile" data-testid={`provider-row-models-${view.id}`}
            aria-label={t('settings.providerModelsExpand')} aria-haspopup={modelsOpensDialog ? 'dialog' : undefined} disabled={busy || pending || !summary} onClick={onViewModels}>
            <Layers size={20} aria-hidden className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <strong className="block font-semibold">{t('directory.available')}</strong>
              <span className="mt-1 block truncate text-aux text-muted-foreground">{summary || t('settings.providerNoModels')}</span>
            </span>
            <span className="shrink-0 text-aux tabular-nums text-muted-foreground">{view.models.length}</span>
            <ChevronRight size={16} aria-hidden className="shrink-0 text-muted-foreground" />
          </button>
        </div>

        <p className="px-1 text-aux text-muted-foreground">{t(!isSubscription ? 'settings.providerCustomHint'
          : view.agents.some(a => a.subscription?.inherited) ? 'settings.providerInheritedHint' : 'directory.hint')}</p>

        {isSubscription ? (
          canManageLogout ? (
            <div className="provider-group">
              <button
                type="button"
                className="provider-line hover:bg-card-hover"
                data-density="mobile"
                data-testid={`provider-row-logout-${view.id}`}
                disabled={busy || pending}
                onClick={onLogout}
              >
                <User size={18} aria-hidden className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 font-semibold">{t('directory.manage')}</span>
                <ChevronRight size={16} aria-hidden className="shrink-0 text-muted-foreground" />
              </button>
            </div>
          ) : (
            <p className="px-1 text-aux text-muted-foreground">{view.manualHint || t('directory.owner')}</p>
          )
        ) : (
          <div className="flex flex-col gap-2">
            <Button
              density="mobile"
              variant="destructive"
              size="action"
              fullWidth
              type="button"
              data-testid={`provider-row-delete-${view.id}`}
              disabled={busy || pending || hasActive}
              onClick={onDelete}
            >
              <Trash2 size={16} aria-hidden />{t('settings.providerDelete')}
            </Button>
            {hasActive && <p className="px-1 text-caption text-muted-foreground">{t('settings.providerDeleteBlockedShort')}</p>}
          </div>
        )}
        {view.manualHint && !isSubscription ? (
          <p className="px-1 text-caption text-muted-foreground">{view.manualHint}</p>
        ) : null}
        {error ? (
          <p className="px-1 text-caption text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </Surface>
    );
  }

  return (
    <Surface level="flat" padding="none" bordered={false} specular={false}
      className="flux-provider-row flex flex-col gap-6" data-density={density} data-provider-key={view.key}>
      <div className="flex min-w-0 items-center gap-3">
        <ProviderMark view={view} />
        <div className="min-w-0 flex-1">
          <span className="sr-only">{view.name}</span>
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-section font-semibold">{t(isSubscription ? 'directory.subscriptions' : 'directory.custom')}</strong>
            {usable && <Badge variant="success" size="status">{t(view.availability === 'active' ? 'settings.providerAvailabilityActive' : 'settings.providerAvailabilityReady')}</Badge>}
          </div>
          {detail && <div className="mt-1 truncate text-aux text-muted-foreground">{detail}</div>}
        </div>
        {!isSubscription && <Button density={density} type="button" variant="ghost" size="icon-sm"
          data-testid={`provider-row-edit-${view.id}`} aria-label={t('settings.providerEdit')}
          disabled={busy || pending} onClick={onEdit}><Pencil size={16} aria-hidden /></Button>}
      </div>
      <div className="provider-group">
        <button type="button" className="provider-line hover:bg-card-hover" data-density={density} data-testid={`provider-row-models-${view.id}`}
          aria-label={t('settings.providerModelsExpand')} aria-haspopup={modelsOpensDialog ? 'dialog' : undefined} disabled={busy || pending || !summary} onClick={onViewModels}>
          <Layers size={20} aria-hidden />
          <span className="min-w-0 flex-1">
            <strong className="block font-semibold">{t('directory.available')}</strong>
            <span className="mt-1 block truncate text-aux text-muted-foreground">{summary || t('settings.providerNoModels')}</span>
          </span>
          <span className="text-aux text-muted-foreground">{view.models.length}</span>
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>

      <AgentBindingGrid access={access}
        density={density}
        view={view}
        bots={bots}
        busy={busy || pending}
        attachFlow={attachFlow}
        onToggle={onToggleAgent}
        onRequestSwitchDefault={onRequestSwitchDefault}
        onDirectAttach={onDirectAttach}
        onRetryAttachKey={onRetryAttachKey}
        onEditAttachKey={onEditAttachKey}
        onCancelAttach={onCancelAttach}
      />

      <p className="text-aux text-muted-foreground">{t(!isSubscription ? 'settings.providerCustomHint'
        : view.agents.some(a => a.subscription?.inherited) ? 'settings.providerInheritedHint' : 'directory.hint')}</p>
      <div className="flex flex-wrap items-center gap-3">
          {isSubscription ? view.logoutProfiles?.length === 0 && !view.manualHint ? (
            <p className="text-aux text-muted-foreground">{view.manualHint || t('directory.owner')}</p>
          ) : (
            <Button
              density={density}
              variant="ghost"
              size="xs"
              type="button"
              data-testid={`provider-row-logout-${view.id}`}
              disabled={busy || pending}
              onClick={onLogout}
            >
              <User size={16} aria-hidden />{t('directory.manage')}
            </Button>
          ) : (
            <>
              <Tooltip content={t('settings.providerDeleteBlockedShort')} placement="bottom" disabled={!hasActive}>
                <span className="inline-flex">
                  <Button
                    density={density}
                    variant="ghost-destructive"
                    size="sm"
                    type="button"
                    data-testid={`provider-row-delete-${view.id}`}
                    disabled={busy || pending || hasActive}
                    onClick={onDelete}
                  >
                    <Trash2 size={16} aria-hidden />{t('settings.providerDelete')}
                  </Button>
                </span>
              </Tooltip>
            </>
          )}
        {hasActive && !isSubscription && <span className="text-caption text-muted-foreground">{t('settings.providerDeleteBlockedShort')}</span>}
      </div>
      {view.manualHint && !isSubscription ? (
        <p className="mt-1 text-caption text-muted-foreground">{view.manualHint}</p>
      ) : null}
      {error ? (
        <p className="mt-1 text-caption text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </Surface>
  );
}

type RowActionOutcome = { ok: boolean; message?: string };

interface RowActionState {
  id: string;
  pending: boolean;
  error: string;
}

function useRowAction(): [RowActionState, (id: string, task: () => Promise<RowActionOutcome>) => void] {
  const [state, setState] = React.useState<RowActionState>({ id: '', pending: false, error: '' });
  const run = (id: string, task: () => Promise<RowActionOutcome>): void => {
    setState({ id, pending: true, error: '' });
    void task().then((result) => {
      setState({ id, pending: false, error: result.ok ? '' : result.message || '' });
    });
  };
  return [state, run];
}

interface ProviderNav {
  title: string;
  onBack: () => void;
  backDisabled?: boolean;
  searchable?: boolean;
  rightAction?: React.ReactNode;
}

export function ProvidersAdminPanel({
  onHeaderChange,
  mobileQuery,
  modelQuery,
  snapshot,
  actions,
  mobileShell,
}: {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  onHeaderChange?: (nav: ProviderNav | null) => void;
  mobileQuery?: string;
  modelQuery?: string;
  mobileShell?: {
    onNestedNavChange: (nav: ProviderNav | null) => void;
    onHeaderActionChange?: (action: React.ReactNode) => void;
  };
}): React.ReactElement {
  const isMobileShell = Boolean(mobileShell);
  const density = isMobileShell ? 'mobile' : 'desktop';
  const [managedKey, setManagedKey] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<DirectoryTab>('providers');
  const [query, setQuery] = React.useState('');
  const [loginTarget, setLoginTarget] = React.useState<{providerId: string; profile: string}>();
  const [chooseFor, setChooseFor] = React.useState<string>();
  const [managing, setManaging] = React.useState(false);
  const [modelBusy, setModelBusy] = React.useState(false);
  const gatewayId = snapshot.selectedGatewayId ?? '';
  const pageBack = React.useRef<(() => void) | null>(null);
  const [stepTitle, setStepTitle] = React.useState('');
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<{ row: CustomEndpointRow; profiles: string[] } | null>(null);
  const [modelsProviderKey, setModelsProviderKey] = React.useState<string | null>(null);
  const [navDir, setNavDir] = React.useState<'push' | 'pop'>('push');
  const [switchTarget, setSwitchTarget] = React.useState<{
    view: ProviderView;
    profile: string;
    displayName: string;
    currentModel?: string;
  } | null>(null);
  const switchBusyRef = React.useRef(false);
  const [switchBusy, setSwitchBusy] = React.useState(false);
  const [attachFlow, setAttachFlow] = React.useState<ProviderAttachFlow | null>(null);
  const attachToken = React.useRef(0);
  const attachLiveToken = React.useRef(0);
  const attachFlowRef = React.useRef<ProviderAttachFlow | null>(null);
  attachFlowRef.current = attachFlow;
  const [attachRowErrors, setAttachRowErrors] = React.useState<Record<string, string>>({});
  const [deleteState, runDelete] = useRowAction();
  const [logoutState, runLogout] = useRowAction();

  // 宿主漏字段时不能让整棵设置树崩掉：设置页是全屏对话框，崩了等于什么都点不了。
  const bots = snapshot.bots ?? [];
  const failures = snapshot.providerFailures ?? [];

  const lastViewsRef = React.useRef<readonly ProviderView[] | undefined>(undefined);
  const picked = pickProviderViewsState(snapshot.providerViews, lastViewsRef.current);
  lastViewsRef.current = picked.lastReady;
  const providerViewsState = picked.state;
  const views = providerViewsState.status === 'ready' ? providerViewsState.data : undefined;
  const managed = views?.find(view => view.key === managedKey);
  React.useEffect(() => {
    if (managedKey && views && !managed) {
      setManagedKey(null);
      setManaging(false);
      setChooseFor(undefined);
      setNavDir('pop');
    }
  }, [managedKey, managed, views]);
  const viewsRef = React.useRef<readonly ProviderView[] | undefined>(views);
  viewsRef.current = views;
  const activeFlow = reconcileAttachFlow(attachFlow, views);

  const modelsTarget = modelsProviderKey
    ? (views ?? []).find((item) => item.key === modelsProviderKey) ?? null
    : null;

  React.useEffect(() => {
    if (views && modelsProviderKey && !modelsTarget) {
      setModelsProviderKey(null);
    }
  }, [views, modelsProviderKey, modelsTarget]);

  const handleSwitchBusyChange = React.useCallback((nextBusy: boolean): void => {
    switchBusyRef.current = nextBusy;
    setSwitchBusy(nextBusy);
  }, []);

  const closeAddEdit = React.useCallback((): void => {
    setNavDir('pop');
    setDialogOpen(false);
    setEditing(null);
    setLoginTarget(undefined);
    setStepTitle('');
  }, []);

  const closeModels = React.useCallback((): void => {
    setNavDir('pop');
    setChooseFor(undefined);
    setModelsProviderKey(null);
  }, []);

  const closeSwitchDefault = React.useCallback((): void => {
    if (switchBusyRef.current) return;
    setNavDir('pop');
    setSwitchTarget(null);
    setSwitchBusy(false);
  }, []);

  const closeManage = React.useCallback(() => setManaging(false), []);
  const directoryPosition = React.useRef<{top:number; key:string} | null>(null);
  const content = React.useRef<HTMLDivElement>(null);
  const page = dialogOpen ? stepTitle || 'add' : modelsTarget ? 'models' : switchTarget ? 'switch'
    : managing ? 'logout' : managed ? 'detail' : 'directory';
  React.useLayoutEffect(() => {
    const scroller = content.current?.closest?.('.m-settings-page__scroll, [data-settings-scroll]');
    if (!scroller) return;
    const restore = page === 'directory' && directoryPosition.current;
    if (restore) {
      scroller.scrollTop = restore.top;
      const row = Array.from(scroller.querySelectorAll<HTMLElement>('[data-provider-key]'))
        .find(node => node.dataset.providerKey === restore.key);
      row?.focus({preventScroll:true});
      directoryPosition.current = null;
    } else if (page !== 'directory') scroller.scrollTop = 0;
  }, [page]);

  const nestedNavCallbackRef = React.useRef(mobileShell?.onNestedNavChange ?? onHeaderChange);
  nestedNavCallbackRef.current = mobileShell?.onNestedNavChange ?? onHeaderChange;
  const headerActionRef = React.useRef(mobileShell?.onHeaderActionChange);
  headerActionRef.current = mobileShell?.onHeaderActionChange;
  const openAddRef = React.useRef<() => void>(() => {});
  const openEditRef = React.useRef<(view: ProviderView) => void>(() => {});
  const managedRef = React.useRef<ProviderView | undefined>(managed);
  managedRef.current = managed;

  const managedFlow = activeFlow?.providerKey === managed?.key ? activeFlow : null;
  const managedPending = Boolean(
    managed && (
      (deleteState.pending && deleteState.id === managed.id) ||
      (logoutState.pending && logoutState.id === managed.id) ||
      (managedFlow ? isAttachFlowBusy(managedFlow) : false)
    ),
  );

  React.useLayoutEffect(() => {
    const notifyHeader = headerActionRef.current;
    if (!notifyHeader) return;
    if (isMobileShell && !managed && !dialogOpen && !modelsTarget && !switchTarget) {
      notifyHeader(
        <Button
          density="mobile"
          variant="ghost"
          size="icon-sm"
          type="button"
          data-testid="provider-add-btn"
          aria-label={t('mobile.botHub.addProvider')}
          onClick={() => openAddRef.current()}
        >
          <Plus size={20} aria-hidden />
        </Button>,
      );
      return;
    }
    notifyHeader(null);
  }, [isMobileShell, managed?.key, dialogOpen, modelsTarget, switchTarget, snapshot.locale]);

  React.useLayoutEffect(() => {
    const notify = nestedNavCallbackRef.current;
    if (!notify) return;
    if (dialogOpen) {
      notify({
        title: loginTarget ? t('settings.providerLogin') : stepTitle || (editing ? t('settings.editTitle') : t('settings.addTitle')),
        onBack: () => (pageBack.current ?? closeAddEdit)(),
      });
      return;
    }
    if (modelsTarget) {
      notify({
        title: chooseFor ? t('flow.models') : modelsTarget.name, searchable: true, backDisabled: modelBusy,
        onBack: closeModels,
      });
      return;
    }
    if (switchTarget) {
      notify({
        title: t('settings.providerSwitchTitle'),
        onBack: closeSwitchDefault,
        backDisabled: switchBusy, searchable: true,
      });
      return;
    }
    if (managed) {
      if (managing) {
        notify({ title: t('directory.manage'), onBack: closeManage });
        return;
      }
      const editAction = isMobileShell && managed.kind !== 'subscription' ? (
        <Button
          density="mobile"
          type="button"
          variant="ghost"
          size="icon-sm"
          data-testid={`provider-row-edit-${managed.id}`}
          aria-label={t('settings.providerEdit')}
          disabled={snapshot.providerAdminBusy || managedPending}
          onClick={() => { if (managedRef.current) openEditRef.current(managedRef.current); }}
        >
          <Pencil size={18} aria-hidden />
        </Button>
      ) : undefined;
      notify({
        title: managed.name,
        rightAction: editAction,
        onBack: () => { setManagedKey(null); setNavDir('pop'); },
      });
      return;
    }
    notify(null);
  }, [stepTitle, chooseFor, managing, closeManage, modelBusy, loginTarget, managed?.key, managed?.id, managed?.name, managed?.kind, managedPending, snapshot.providerAdminBusy, snapshot.locale, dialogOpen, editing, modelsTarget, switchTarget, switchBusy, isMobileShell, closeAddEdit, closeModels, closeSwitchDefault]);

  React.useEffect(() => {
    return () => {
      switchBusyRef.current = false;
      nestedNavCallbackRef.current?.(null);
      headerActionRef.current?.(null);
    };
  }, []);

  const clearRowError = React.useCallback((providerKey: string): void => {
    setAttachRowErrors((prev) => {
      if (!prev[providerKey]) return prev;
      const next = { ...prev };
      delete next[providerKey];
      return next;
    });
  }, []);

  React.useEffect(() => {
    if (shouldClearAttachFlow(attachFlow, views)) {
      const preserved = attachFlow?.phase === 'needs-key' ? attachFlow.error : undefined;
      if (preserved && attachFlow) {
        setAttachRowErrors((prev) => ({ ...prev, [attachFlow.providerKey]: preserved }));
      }
      attachFlowRef.current = null;
      setAttachFlow(null);
    }
  }, [attachFlow, views]);

  const dispatchAttachToggle = (
    target: { providerKey: string; providerId: string; profile: string; providerName: string; botName: string },
    token: number,
    apiKey?: string,
  ): void => {
    const settle = (result: { ok: boolean; needsKey?: boolean; message?: string }, failureMessage: string): void => {
      const current = attachFlowRef.current;
      const surface = routeAttachFailure(current, {
        providerKey: target.providerKey,
        profile: target.profile,
        token,
      });
      const plan = planAttachSettlement(result, surface, failureMessage);
      if (plan.kind === 'settle-strip') {
        const nextFlow = current
          ? reduceAttachFlow(current, { type: 'settle', token, outcome: plan.outcome })
          : null;
        if (
          plan.outcome.ok === false
          && nextFlow
          && shouldClearAttachFlow(nextFlow, viewsRef.current)
        ) {
          // 例如网关在 reload 后意外将目标变为 active（default-changed），补密钥条会立刻收起，必须转成行级可见错误。
          attachFlowRef.current = null;
          setAttachFlow(null);
          setAttachRowErrors((prev) => ({ ...prev, [target.providerKey]: failureMessage }));
          return;
        }
        attachFlowRef.current = nextFlow;
        setAttachFlow(nextFlow);
        return;
      }
      if (surface.kind === 'direct') {
        const nextFlow = current
          ? reduceAttachFlow(current, { type: 'settle', token, outcome: { ok: false } })
          : null;
        attachFlowRef.current = nextFlow;
        setAttachFlow(nextFlow);
      }
      setAttachRowErrors((prev) => ({ ...prev, [plan.providerKey]: plan.message }));
    };

    void actions
      .onToggleProviderAgent(target.providerId, target.profile, true, apiKey)
      .then((result) => {
        settle(result, result.message || t('settings.providerToggleFailed'));
        if (shouldNotifyAttachDone(result, attachLiveToken.current, token)) {
          actions.onNotify(
            t('settings.providerAttachEnableDone', { provider: target.providerName, bot: target.botName }),
          );
        }
      })
      .catch((error: unknown) => {
        settle(
          { ok: false },
          error instanceof Error ? error.message : t('settings.providerToggleFailed'),
        );
      });
  };

  const startDirectAttach = (view: ProviderView, profile: string): void => {
    const token = ++attachToken.current;
    attachLiveToken.current = token;
    clearRowError(view.key);
    const nextFlow = beginAttachFlow({ providerKey: view.key, providerId: view.id, profile }, token);
    attachFlowRef.current = nextFlow;
    setAttachFlow(nextFlow);
    const botName = bots.find((bot) => bot.profile === profile)?.displayName || profile;
    dispatchAttachToggle(
      { providerKey: view.key, providerId: view.id, profile, providerName: view.name, botName },
      token,
    );
  };

  const retryAttachWithKey = (): void => {
    const current = attachFlowRef.current;
    if (!current || isAttachFlowBusy(current) || current.phase !== 'needs-key') return;
    const targetView = viewsRef.current?.find((item) => item.key === current.providerKey);
    const providerName = targetView?.name || current.providerId;
    const botName = bots.find((bot) => bot.profile === current.profile)?.displayName || current.profile;
    const token = ++attachToken.current;
    attachLiveToken.current = token;
    clearRowError(current.providerKey);
    const nextFlow = reduceAttachFlow(current, { type: 'submit', token });
    attachFlowRef.current = nextFlow;
    setAttachFlow(nextFlow);
    dispatchAttachToggle(
      {
        providerKey: current.providerKey,
        providerId: current.providerId,
        profile: current.profile,
        providerName,
        botName,
      },
      token,
      current.draftKey,
    );
  };

  /** 取消 / 收起：作废在途令牌，迟滞响应不得再弹提示。 */
  const cancelAttach = (): void => {
    attachLiveToken.current = 0;
    const current = attachFlowRef.current;
    const nextFlow = current ? reduceAttachFlow(current, { type: 'cancel' }) : null;
    attachFlowRef.current = nextFlow;
    setAttachFlow(nextFlow);
  };

  const defaultProfile = snapshot.scopedProfile || snapshot.gateway.profileName || bots[0]?.profile || 'default';

  const openAdd = (): void => {
    setNavDir('push');
    setModelsProviderKey(null);
    setSwitchTarget(null);
    setEditing(null);
    setDialogOpen(true);
  };
  const openEdit = (view: ProviderView): void => {
    const row = snapshot.customEndpoints.status === 'ready'
      ? snapshot.customEndpoints.data.find(
          (item) => normalizeEndpointId(item.id) === normalizeEndpointId(view.id),
        )
      : undefined;
    if (!row) {
      actions.onNotify(t('settings.providerEditUnavailable'));
      return;
    }
    const enabledProfiles = resolveEditProfiles(view, snapshot.endpointProfiles);
    setNavDir('push');
    setModelsProviderKey(null);
    setSwitchTarget(null);
    setEditing({ row, profiles: enabledProfiles });
    setDialogOpen(true);
  };
  openAddRef.current = openAdd;
  openEditRef.current = openEdit;
  const openModels = (view: ProviderView): void => {
    setNavDir('push');
    setDialogOpen(false);
    setEditing(null);
    setSwitchTarget(null);
    setModelsProviderKey(view.key);
  };

  const handleSwitchConfirm = async ({
    newProviderId,
    newModel,
    confirmExpensive,
  }: {
    newProviderId: string;
    newModel: string;
    confirmExpensive: boolean;
  }): Promise<SettingsActionResult & { confirmRequired?: boolean; step?: 'switch' | 'disable' }> => {
    if (!switchTarget) return { ok: false };
    const outcome = await actions.onSwitchDefaultAndDisableProvider({
      profile: switchTarget.profile,
      disableProviderId: switchTarget.view.id,
      newProviderId,
      newModel,
      confirmExpensive,
    });
    if (outcome.ok) {
      const targetProviderName = (views ?? []).find(
        (item) => normalizeEndpointId(item.id) === normalizeEndpointId(newProviderId),
      )?.name ?? newProviderId;
      actions.onNotify(
        t('settings.providerSwitchDone', {
          bot: switchTarget.displayName,
          model: presentModel(newModel, targetProviderName).name,
          provider: switchTarget.view.name,
        }),
      );
    }
    return outcome;
  };

  const selectedGateway = snapshot.gateways?.find(g => g.id === snapshot.selectedGatewayId);
  const agent = modelsTarget?.agents.find(a => a.profile === chooseFor);
  const modelList = chooseFor ? agent?.models ?? [] : modelsTarget?.models ?? [];
  const add = <Button density={density} variant="outline" size="sm" type="button"
    data-testid="provider-add-btn" onClick={openAdd}>
    <Plus size={16} aria-hidden />{t(isMobileShell ? 'mobile.botHub.addProvider' : 'settings.providerAdd')}
  </Button>;
  const backButton = (onBack: () => void): React.ReactNode => isMobileShell || onHeaderChange ? null : (
    <Button variant="ghost" type="button" size="sm" className="self-start" onClick={onBack} data-testid="provider-page-back">
      <ArrowLeft size={16} aria-hidden/>{t('flow.back')}
    </Button>
  );
  if (dialogOpen) {
    return (
      <AddProviderDialog
        key="add-provider" density={density} pageBack={pageBack} embeddedHeader={!!onHeaderChange || isMobileShell}
        onStepTitle={setStepTitle} loginTarget={loginTarget} defaultTab={loginTarget ? 'subscription' : undefined}
        open
        presentation="page"
        onClose={closeAddEdit}
        bots={bots}
        defaultProfile={defaultProfile}
        snapshot={snapshot}
        actions={actions}
        editing={editing?.row ?? null}
        editingProfiles={editing?.profiles}
      />
    );
  }

  if (modelsTarget) {
    return (
      <div ref={content} className="flux-flow-page text-foreground">{backButton(closeModels)}<ModelPickerDialog
        key="model-picker"
        open
        presentation="page"
        onClose={closeModels}
        title={modelsTarget.name}
        subtitle={agent ? t('directory.setFor',{bot:agent.displayName}) : t('settings.providerModelsReadonlyHint', { count: modelList.length })}
        pageQuery={modelQuery} currentModel={agent?.state === 'active' ? agent.detail : undefined}
        busy={snapshot.providerAdminBusy}
        onPick={agent ? async (model, confirmed) => {
          setModelBusy(true);
          try {
            return await actions.onActivateProvider(modelsTarget.id, model, confirmed, {gatewayId, profile:agent.profile});
          } finally {
            setModelBusy(false);
          }
        } : undefined}
        providerName={modelsTarget.name}
        models={modelList}
        pageDensity={density}
      /></div>
    );
  }

  if (switchTarget) {
    return (
      <div ref={content} className="flux-flow-page text-foreground">{backButton(closeSwitchDefault)}<SwitchDefaultProviderDialog
        key="switch-default" pageQuery={modelQuery}
        open
        presentation="page"
        onClose={closeSwitchDefault}
        onBusyChange={handleSwitchBusyChange}
        botProfile={switchTarget.profile}
        botDisplayName={switchTarget.displayName}
        currentModel={switchTarget.currentModel}
        providerView={switchTarget.view}
        allViews={views ?? []}
        busy={snapshot.providerAdminBusy}
        onConfirm={handleSwitchConfirm}
        pageDensity={density}
      /></div>
    );
  }

  if (managed && managing) {
    const inherited = managed.agents.filter(a => a.subscription?.inherited);
    return <div ref={content} className="flux-providers text-foreground flex flex-col gap-4"
      data-provider-key={managed.key} data-density={density}>
      {backButton(closeManage)}
      <div className="flex min-w-0 items-center gap-3"><ProviderMark view={managed} />
        <strong className="truncate text-section font-semibold">{managed.name}</strong>
      </div>
      <div className="provider-group">
        {managed.agents.filter(a => managed.logoutProfiles?.includes(a.profile)).map(owner => {
          const blockers = [owner,...inherited].filter(a=>a.state === 'active');
          return <div key={owner.profile} className="provider-line">
            <span aria-hidden dangerouslySetInnerHTML={{__html:renderBotAvatar(owner.profile,owner.displayName,
              bots.find(b=>b.profile === owner.profile)?.avatar,32,'circle')}} />
            <div className="min-w-0 flex-1">
              <strong className="block truncate font-semibold">{owner.displayName}</strong>
              <p className="mt-1 text-aux text-muted-foreground">
                {blockers.length ? t('settings.providerSignOutBlocked',{bots:blockers.map(a=>a.displayName).join(', ')})
                  : owner.state === 'error' ? t('settings.loadFailed') : t('directory.signed')}
              </p>
            </div>
            <Button variant="ghost-destructive" size="sm" density={density} data-testid={`provider-disconnect-${owner.profile}`}
              disabled={!!blockers.length || owner.state !== 'ready' || logoutState.pending || snapshot.providerAdminBusy}
              onClick={() => runLogout(managed.id, () => actions.onLogoutProvider(managed.id,{gatewayId,profile:owner.profile}))}>
              {t('settings.providerLogout')}
            </Button>
          </div>;
        })}
      </div>
      {inherited.length > 0 && <p className="text-aux text-muted-foreground">
        {t('settings.providerInheritedWarning',{bots:inherited.map(a=>a.displayName).join(', ')})}
      </p>}
      {!managed.logoutProfiles?.length && <p>{t('directory.out')}</p>}
      {logoutState.error && <p className="text-aux text-destructive" role="alert">{logoutState.error}</p>}
    </div>;
  }
  return (
    <div ref={content} className={cn('flux-providers text-foreground', navDir === 'pop' && 'hf-nav-pop')} data-density={density}>
      <section className={cn('flex min-w-0 flex-col', isMobileShell ? 'gap-3' : 'gap-4')}>
        {managed ? (
          backButton(() => setManagedKey(null))
        ) : !isMobileShell ? (
          <DirectoryTools views={views ?? []} density={density} action={add} tab={tab} setTab={setTab} query={query} setQuery={setQuery} />
        ) : null}
        {failures.length > 0 ? (
          <div className="mb-2 flex flex-col gap-1">
            {failures.map((failure) => (
              <p key={failure.profile} className="text-caption text-destructive" role="alert">
                {failure.displayName} · {failure.message}
              </p>
            ))}
          </div>
        ) : null}

        <LoadBoundary
          state={providerViewsState}
          onRetry={actions.onReloadProviders}
          emptyLabel={t('settings.providersEmpty')}
        >
          {(rows) => !managed ? (
            <ProviderDirectory views={rows} density={density} tab={tab} query={mobileQuery ?? query}
              open={view => {
                const scroller = content.current?.closest?.('.m-settings-page__scroll, [data-settings-scroll]');
                if (scroller) directoryPosition.current = {top:scroller.scrollTop, key:view.key};
                setNavDir('push');
                setManagedKey(view.key);
              }} />
          ) : (
            <div className="flex flex-col">
              {rows.map((view) => {
                if (view.key !== managed.key) return null;
                const rowAttachFlow = activeFlow?.providerKey === view.key ? activeFlow : null;
                const pending =
                  (deleteState.pending && deleteState.id === view.id) ||
                  (logoutState.pending && logoutState.id === view.id) ||
                  (rowAttachFlow ? isAttachFlowBusy(rowAttachFlow) : false);
                const error =
                  deleteState.id === view.id
                    ? deleteState.error
                    : logoutState.id === view.id
                      ? logoutState.error
                      : attachRowErrors[view.key] || '';
                return (
                  <ProviderRow
                    key={view.key}
                    view={view}
                    access={{
                      retry: actions.onReloadProviders,
                      login: a => { setLoginTarget({providerId:view.id,profile:a.profile}); openAdd(); },
                      select: a => { setChooseFor(a.profile); openModels(view); },
                    }}
                    busy={snapshot.providerAdminBusy}
                    pending={pending}
                    error={error}
                    bots={bots}
                    attachFlow={rowAttachFlow}
                    modelsOpensDialog={false}
                    hideInlineEdit={isMobileShell}
                    rowDensity={density}
                    onToggleAgent={(profile, nextChecked, apiKey) => {
                      clearRowError(view.key);
                      return actions.onToggleProviderAgent(view.id, profile, nextChecked, apiKey);
                    }}
                    onRequestSwitchDefault={(agent) => {
                      const botDisplayName =
                        bots.find((bot) => bot.profile === agent.profile)?.displayName
                        || agent.displayName
                        || agent.profile;
                      clearRowError(view.key);
                      switchBusyRef.current = false;
                      setSwitchBusy(false);
                      setSwitchTarget({
                        view,
                        profile: agent.profile,
                        displayName: botDisplayName,
                        currentModel: agent.detail,
                      });
                    }}
                    onDirectAttach={(profile) => startDirectAttach(view, profile)}
                    onRetryAttachKey={retryAttachWithKey}
                    onEditAttachKey={(draftKey) => {
                      const current = attachFlowRef.current;
                      const nextFlow = current ? reduceAttachFlow(current, { type: 'edit-key', draftKey }) : null;
                      attachFlowRef.current = nextFlow;
                      setAttachFlow(nextFlow);
                    }}
                    onCancelAttach={cancelAttach}
                    onViewModels={() => openModels(view)}
                    onEdit={() => openEdit(view)}
                    onDelete={() => runDelete(view.id, () => actions.onDeleteEndpoint(view.id))}
                    onLogout={() => {
                      if (view.manualHint) runLogout(view.id, () => actions.onLogoutProvider(view.id));
                      else setManaging(true);
                    }}
                  />
                );
              })}
            </div>
          )}
        </LoadBoundary>
      </section>

    </div>
  );
}
