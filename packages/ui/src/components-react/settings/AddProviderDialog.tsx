import * as React from 'react';
import { Check, ArrowLeft, ArrowRight, ChevronRight, Eye, EyeOff, Server, User } from 'lucide-react';
import {
  deriveEndpointId,
  type CustomEndpointRow,
  type EndpointProbe,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { ProviderMark } from './ProviderDirectory.js';
import { FanOutMemberList } from './FanOutMemberList.js';
import { LoadBoundary } from './LoadBoundary.js';
import { BotSelector } from '../patterns/BotSelector.js';
import { LoginPanel, type LoginState } from './LoginPanel.js';
import { ModelPickerField } from './ModelPicker.js';
import {
  applyProbeResultToDraft,
  buildSaveEndpointOptions,
  createOAuthLoginCoordinator,
  defaultSelectedProfiles,
  formatFanOutWarning,
  formReducer,
  hasStoredEndpointKey,
  initialFormState,
  type OAuthLoginCoordinator,
} from './providerDialogLogic.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SettingField, SettingTwoColumn } from './SettingRow.js';
import { Surface } from '../primitives/Surface.js';
import { Switch } from '../primitives/Switch.js';
import type { SettingsActions, SettingsBotRow, SettingsSnapshot } from './settingsModel.js';

export type AddProviderTab = 'subscription' | 'custom';

/**
 * 探测结果。
 *
 * 【设计意图 (Why)】
 *   网关返回的 detail 常含英文原文且混杂传输告警与 401 鉴权失败，
 *   这里拆成「中文结论 + 原始次要信息」两层，保证用户一眼读懂下一步该改地址还是改密钥。
 */
function ProbeLine({
  probe,
  surface = 'raised',
}: {
  probe: EndpointProbe;
  surface?: 'raised' | 'card';
}): React.ReactElement {
  if (probe.kind === 'ok') {
    return (
      <Surface
        level={surface}
        padding="none"
        bordered={surface === 'card'}
        specular={surface === 'card'}
        className="px-3 py-2"
      >
        <p className="text-caption text-success" role="status">
          {t('settings.providerTestOk', { count: probe.modelCount })}
        </p>
      </Surface>
    );
  }
  const authFailed =
    probe.kind === 'warning' && /api key|unauthor|\b401\b|reject/i.test(probe.message || '');
  const headline =
    probe.kind === 'unreachable'
      ? t('settings.providerTestUnreachable')
      : authFailed
        ? t('settings.providerTestAuthFailed')
        : t('settings.customEndpointProbeWarning');
  const tone = probe.kind === 'unreachable' || authFailed ? 'text-destructive' : 'text-warning';
  return (
    <Surface
      level={surface}
      padding="none"
      bordered={surface === 'card'}
      specular={surface === 'card'}
      role="alert"
      className="px-3 py-2"
    >
      <p className={`text-caption ${tone}`}>{headline}</p>
      {probe.message ? (
        <p className="mt-1 text-caption text-muted-foreground">
          {t('settings.providerTestDetailsLine', { message: probe.message })}
        </p>
      ) : null}
    </Surface>
  );
}

/**
 * 添加 / 编辑提供商弹窗。
 *
 * 【设计意图 (Why)】
 *   把添加订阅与配置自定义端点的低频流程收进专注模态层，采用
 *   「固定顶栏 + 双列页签（仅新增态）+ 发丝线分隔扁平表单（SettingTwoColumn）+ 固定底栏」结构：
 *   1. 新建自定义端点时不锁任何默认 BOT，用户自由点选要开启的 BOT；
 *   2. 保存始终保持 `makeDefault: false`，绝不顺手篡改任何 BOT 的当前默认模型；
 *   3. 编辑模式把已开启成员作为 `targetProfiles` 同步写入，保证列表提示与实际落盘一致。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. `useEffect` 若把 `bots` / `defaultProfile` 放进无防抖重置分支，背景快照刷新会清空用户正在填写的草稿；
 *      现在按开窗会话 key 切换才重置，打开期间刷新外围快照绝不丢草稿；
 *   2. 轮询设备码登录若不追踪定时器与代次令牌，关闭/卸载后仍会在后台每 3 秒请求网关；
 *      全部收归 `createOAuthLoginCoordinator` 与 `opEpochRef`，关闭、取消与卸载恒清净。
 *
 * 【约束与规则 (Rules)】
 *   1. 高度受 `max-h-modal-md` 约束，宽度 `max-w-xl`，分区用发丝线分隔（bg-border-subtle）+ 4px 整数网格，避免多层嵌套边框；
 *   2. 所有 `window.setTimeout` 仅由 `oauthRef` 统一管理并在关闭与卸载时 `dispose()`；
 *   3. `portal={false}` 不可省略（遵循 `primitives/Dialog` 的设置作用域与 SSR 规则）。
 */
export function AddProviderDialog({
  open,
  onClose,
  bots,
  defaultProfile,
  snapshot,
  actions,
  editing,
  editingProfiles,
  defaultTab: initialTab,
  presentation = 'dialog',
  density,
  pageBack,
  embeddedHeader,
  onStepTitle,
  loginTarget,
}: {
  open: boolean;
  onClose: () => void;
  bots: readonly SettingsBotRow[];
  defaultProfile: string;
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  editing: CustomEndpointRow | null;
  editingProfiles?: readonly string[];
  defaultTab?: AddProviderTab;
  presentation?: 'dialog' | 'page';
  density?: 'mobile' | 'desktop';
  embeddedHeader?: boolean;
  onStepTitle?: (title: string) => void;
  loginTarget?: {providerId: string; profile: string};
  pageBack?: React.MutableRefObject<(() => void) | null>;
}): React.ReactElement | null {
  const isEditing = Boolean(editing);
  const isPage = presentation === 'page';
  const controlDensity = density ?? (isPage ? 'mobile' : 'desktop');
  const defaultTab = initialTab ?? 'subscription';
  const firstStep = editing || initialTab === 'custom' ? 'connection' : initialTab === 'subscription' ? 'subscription' : 'choice';
  const [step, setStep] = React.useState<'choice'|'connection'|'subscription'|'models'|'assign'>(firstStep);
  const [tab, setTab] = React.useState<AddProviderTab>(() => (editing ? 'custom' : defaultTab));
  React.useEffect(() => {
    onStepTitle?.(step === 'assign' ? t('flow.bind') : step === 'models' ? t('flow.models')
      : step === 'connection' && !editing ? t('settings.addTabCustom') : step === 'subscription' ? t('settings.addTabSubscription') : '');
  }, [step, editing, onStepTitle]);
  const [login, setLogin] = React.useState<LoginState | null>(null);
  const [showKey, setShowKey] = React.useState(false);
  const [form, dispatchForm] = React.useReducer(
    formReducer,
    undefined,
    () => {
      const initial = initialFormState(editing, editingProfiles, bots, defaultProfile);
      return isPage ? {...initial, makeDefault:false} : initial;
    },
  );

  // 用 ref 读取最新动作回调，避免匿名函数引用变化导致轮询器重建或卸载错杀。
  const actionsRef = React.useRef(actions);
  actionsRef.current = actions;
  const initInputsRef = React.useRef({ bots, defaultProfile, editing, editingProfiles, defaultTab });
  initInputsRef.current = { bots, defaultProfile, editing, editingProfiles, defaultTab };

  const oauthRef = React.useRef<OAuthLoginCoordinator | null>(null);
  const [loginProfile, setLoginProfile] = React.useState(loginTarget?.profile ?? defaultProfile);
  const targetBot = bots.find(b => b.profile === loginProfile);
  const startLogin = React.useCallback((id: string) => {
    oauthRef.current?.dispose();
    const bound = actionsRef.current.bindSubscription?.({
      gatewayId: snapshot.selectedGatewayId ?? '', profile: loginProfile,
    }, id) ?? actionsRef.current;
    oauthRef.current = createOAuthLoginCoordinator({
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (id) => window.clearTimeout(id),
      onStartLogin: bound.onStartLogin,
      onPollLogin: bound.onPollLogin,
      onSubmitLoginCallback: bound.onSubmitLoginCallback ?? (() => Promise.resolve({ ok: false, status: 'failed' })),
      onCancelLogin: bound.onCancelLogin,
      onReloadProviders: bound.onReloadProviders,
      onStateChange: setLogin,
    });
    void oauthRef.current.start(id);
  }, [loginProfile, snapshot.selectedGatewayId]);

  const selected = snapshot.subscriptionCatalog?.status === 'ready'
    ? snapshot.subscriptionCatalog.data.find(row => row.id === loginTarget?.providerId) : undefined;
  const flow = selected?.targets ? selected.targets.find(entry => entry.profile === loginProfile)?.row.flow : selected?.flow;
  React.useEffect(() => {
    if (!open || !loginTarget || (flow !== 'device_code' && flow !== 'pkce')) return;
    // Only initiate after mount, including React's development remount cycle.
    let mounted = true;
    queueMicrotask(() => { if (mounted) startLogin(loginTarget.providerId); });
    return () => { mounted = false; };
  }, [open, loginTarget, flow, startLogin]);

  /** 保护在途 `probe` / `save` 的代数令牌，关闭或重开后作废迟滞回写。 */
  const opEpochRef = React.useRef(0);
  const dispatch = (action: Parameters<typeof dispatchForm>[0]): void => {
    if (action.type === 'field' && !action.patch.models &&
        ('baseUrl' in action.patch || 'apiKey' in action.patch || 'id' in action.patch)) opEpochRef.current++;
    dispatchForm(action);
    if (isPage && action.type === 'initAdd') dispatchForm({type:'setMakeDefault',makeDefault:false});
  };
  const prevSessionKeyRef = React.useRef<string>(
    open ? (editing ? `edit:${editing.id}` : 'add') : 'closed',
  );

  // 卸载时强制销毁设备码轮询定时器并撤回挂起会话。
  React.useEffect(
    () => () => {
      opEpochRef.current += 1;
      oauthRef.current?.dispose();
    },
    [],
  );

  // 只在「开关弹窗」或「切换编辑目标」时重置表单，绝不在打开期间因外围快照更新抹掉用户输入。
  const sessionKey = open ? (editing ? `edit:${editing.id}` : 'add') : 'closed';
  React.useEffect(() => {
    if (prevSessionKeyRef.current === sessionKey) return;
    prevSessionKeyRef.current = sessionKey;
    setStep(firstStep);
    opEpochRef.current += 1;
    oauthRef.current?.dispose();
    setShowKey(false);
    if (!open) {
      setTab(initInputsRef.current.defaultTab);
      return;
    }
    const latest = initInputsRef.current;
    if (latest.editing) {
      setTab('custom');
      dispatch({ type: 'edit', row: latest.editing, enabledProfiles: [...(latest.editingProfiles ?? [])] });
      return;
    }
    setTab(latest.defaultTab);
    dispatch({
      type: 'initAdd',
      initialProfiles: defaultSelectedProfiles(latest.bots, latest.defaultProfile),
    });
  }, [sessionKey, open]);

  const closeWithCleanup = (): void => {
    opEpochRef.current += 1;
    oauthRef.current?.dispose();
    setShowKey(false);
    const latest = initInputsRef.current;
    dispatch({ type: 'initAdd', initialProfiles: defaultSelectedProfiles(latest.bots, latest.defaultProfile) });
    prevSessionKeyRef.current = 'closed';
    onClose();
  };

  const goBack = (): void => {
    if (form.savePending || snapshot.providerAdminBusy) return;
    if (loginTarget) { closeWithCleanup(); return; }
    if (login) { oauthRef.current?.dispose(); setLogin(null); return; }
    if (step === 'choice' || (step === 'connection' && isEditing)) { closeWithCleanup(); return; }
    setShowKey(false);
    setStep(step === 'assign' ? 'models' : step === 'models' ? 'connection' : 'choice');
  };
  React.useLayoutEffect(() => {
    if (!pageBack) return;
    pageBack.current = goBack;
    return () => { pageBack.current = null; };
  });
  if (!open) return null;

  const { draft } = form;
  const derivedId = draft.id || deriveEndpointId(draft.name);
  const hasStoredKey = isEditing && hasStoredEndpointKey(editing);
  // 新建必须带明文密钥；编辑留空表示保留原密钥。
  const keyMissing = !isEditing && draft.apiKey.kind !== 'set';
  const noBotsSelected = !isEditing && bots.length > 0 && form.selectedProfiles.length === 0;
  const busy = snapshot.providerAdminBusy;
  const loginInFlight = Boolean(login && (login.pending || login.status === 'pending'));
  const disabled = busy || form.savePending;
  const saveDisabled =
    disabled
    || keyMissing
    || noBotsSelected
    || !draft.name.trim()
    || !draft.baseUrl.trim()
    || !draft.model.trim();

  const probe = async (): Promise<void> => {
    const runEpoch = ++opEpochRef.current;
    dispatch({ type: 'probeStart' });
    try {
      const result = await actionsRef.current.onProbeEndpoint(draft);
      if (runEpoch !== opEpochRef.current) return;
      dispatch({ type: 'probeResult', probe: result });
      const patch = applyProbeResultToDraft(draft, result);
      if (patch) dispatch({ type: 'field', patch });
    } catch (error: unknown) {
      if (runEpoch !== opEpochRef.current) return;
      dispatch({
        type: 'probeResult',
        probe: {
          kind: 'warning',
          message: error instanceof Error ? error.message : t('settings.providerToggleFailed'),
        },
      });
    }
  };

  const save = async (): Promise<void> => {
    const runEpoch = opEpochRef.current;
    if (isEditing && editingProfiles !== undefined && editingProfiles.length === 0) {
      dispatch({ type: 'saveResult', ok: false, message: t('settings.providerEditUnavailable') });
      return;
    }
    dispatch({ type: 'saveStart' });
    const saveOptions = buildSaveEndpointOptions(isEditing, form.selectedProfiles, editingProfiles, form.makeDefault);
    try {
      const outcome = await actionsRef.current.onSaveEndpoint(draft, saveOptions);
      if (runEpoch !== opEpochRef.current) return;
      if (!outcome.ok) {
        dispatch({ type: 'saveResult', ok: false, message: outcome.message || t('settings.saveFailed') });
        return;
      }
      const failed = (outcome.fanOut || []).filter((item) => !item.ok);
      if (failed.length > 0) {
        // 部分 BOT 写入失败时保留弹窗，让用户看到具体失败的 BOT。
        dispatch({
          type: 'saveResult',
          ok: true,
          warning: formatFanOutWarning(
            t('settings.customEndpointFanOutPartial'),
            failed.map((item) => item.displayName),
          ),
        });
        return;
      }
      actionsRef.current.onNotify(t('settings.customEndpointSaved'));
      closeWithCleanup();
    } catch (error: unknown) {
      if (runEpoch !== opEpochRef.current) return;
      dispatch({
        type: 'saveResult',
        ok: false,
        message: error instanceof Error ? error.message : t('settings.saveFailed'),
      });
    }
  };

  const headerHint = isEditing
    ? t('settings.editCustomHint')
    : tab === 'subscription'
      ? t('settings.addSubscriptionHint')
      : t('settings.addCustomHint');

  const keyPlaceholder = keyMissing
    ? t('settings.customEndpointKeyRequired')
    : draft.apiKey.kind === 'clear'
      ? t('settings.customEndpointKeyClearPending')
      : hasStoredKey
        ? t('settings.customEndpointKeyKeep')
        : '';

  const subHeaderTabs = isEditing ? undefined : (
    <SegmentedControl
      variant="tabs"
      density={controlDensity}
      fullWidth={isPage}
      ariaLabel={t('settings.addTitle')}
      value={tab}
      onChange={(next) => {
        setTab(next);
        if (next === 'custom' && !login) {
          dispatch({
            type: 'initAdd',
            initialProfiles: defaultSelectedProfiles(bots, defaultProfile),
          });
        }
      }}
      options={[
        { value: 'subscription', label: t('settings.addTabSubscription'), icon: <User size={14} />, testId: 'provider-tab-subscription' },
        { value: 'custom', label: t('settings.addTabCustom'), icon: <Server size={14} />, testId: 'provider-tab-custom' },
      ]}
    />
  );

  const footerNoticeNode = tab === 'custom' && (form.error || form.warning || form.notice) ? (
    <>
      {form.error ? (
        <p className="text-caption text-destructive" role="alert">
          {form.error}
        </p>
      ) : null}
      {form.warning ? (
        <p className="text-caption text-warning" role="status">
          {form.warning}
        </p>
      ) : null}
      {form.notice ? (
        <p className="text-caption text-success" role="status">
          {form.notice}
        </p>
      ) : null}
    </>
  ) : undefined;

  const footerLeftNode = tab === 'custom' && isEditing ? (
    <span className="text-caption text-muted-foreground">
      {t('settings.customEndpointMembersHint', { count: editingProfiles?.length ?? 0 })}
    </span>
  ) : undefined;

  const subscriptionBody = (
    <div className="flex flex-col gap-3">
      {loginTarget || login ? <p className="text-body font-semibold">{t('directory.target', {bot:targetBot?.displayName ?? loginProfile})}</p>
        : bots.length > 1 && <BotSelector profiles={bots.map(b => ({id:b.profile,displayName:b.displayName,avatar:b.avatar}))}
          value={loginProfile} onChange={setLoginProfile} density={controlDensity} mode="single" variant="select"
          ariaLabel={t('flow.bind')} includeAll={false} selectTestId="subscription-bot" />}
      {login ? (
        <LoginPanel
          state={login}
          surface={isPage ? 'card' : 'raised'}
          density={controlDensity}
          onCancel={loginTarget ? closeWithCleanup : () => oauthRef.current?.dispose()}
          onDismiss={loginTarget ? closeWithCleanup : () => oauthRef.current?.clear()}
          onSubmitCallback={(code) => { void oauthRef.current?.submitCallback(code); }}
          onCopy={(text) => {
            void Promise.resolve(actionsRef.current.onCopy(text)).then((ok) => {
              if (ok) actionsRef.current.onNotify(t('toast.copied'));
            });
          }}
        />
      ) : null}
      {(!login || !loginTarget) && <LoadBoundary
        state={snapshot.subscriptionCatalog}
        onRetry={actionsRef.current.onReloadProviders}
        emptyLabel={t('settings.addSubscriptionEmpty')}
        density={controlDensity}
        surface={isPage ? 'card' : 'none'}
      >
        {(rows) => {
          const available = rows.flatMap(row => {
            if (loginTarget && row.id !== loginTarget.providerId) return [];
            const target = row.targets ? row.targets.find(entry => entry.profile === loginProfile)?.row : row;
            return target && !target.loggedIn ? [target] : [];
          });
          if (available.length === 0) {
            const emptyNode = <EmptyState size="compact" title={t('settings.addSubscriptionEmpty')} />;
            return isPage ? (
              <Surface level="card" padding="normal" bordered>
                {emptyNode}
              </Surface>
            ) : (
              emptyNode
            );
          }
          return (
            <Surface
              level={isPage ? 'card' : 'raised'}
              padding="none"
              bordered={isPage}
              specular={isPage}
              className="flex flex-col px-3"
            >
              {available.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-col gap-2 border-b border-border-subtle py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  data-subscription-id={row.id}
                >
                  <div className="min-w-0">
                    <span className="block truncate text-body font-medium text-foreground">{row.name}</span>
                    {row.flow === 'external' && row.cliCommand ? (
                      <p className="mt-1 truncate font-code text-caption text-muted-foreground">{row.cliCommand}</p>
                    ) : null}
                  </div>
                  {row.flow === 'external' ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:shrink-0 sm:justify-end sm:gap-1">
                      <span className="text-caption text-muted-foreground">{t('settings.loginManual')}</span>
                      {row.cliCommand ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          density={controlDensity}
                          type="button"
                          data-testid={`provider-sub-copy-${row.id}`}
                          onClick={() => {
                            void Promise.resolve(actionsRef.current.onCopy(row.cliCommand!)).then((ok) => {
                              if (ok) actionsRef.current.onNotify(t('toast.copied'));
                            });
                          }}
                        >
                          {t('settings.loginCopyCommand')}
                        </Button>
                      ) : null}
                    </div>
                  ) : row.flow === 'device_code' || row.flow === 'pkce' ? (
                    <Button
                      size="sm"
                      density={controlDensity}
                      fullWidth={controlDensity === 'mobile'}
                      type="button"
                      data-testid={`provider-sub-login-${row.id}`}
                      disabled={loginInFlight || busy}
                      onClick={() => startLogin(row.id)}
                    >
                      {t('settings.providerLogin')}
                    </Button>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:shrink-0 sm:justify-end sm:gap-1">
                      <span
                        className="text-caption text-muted-foreground"
                        data-testid={`provider-sub-unsupported-${row.id}`}
                      >
                        {t('settings.loginUnsupportedFlow')}
                      </span>
                      {row.cliCommand ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          density={controlDensity}
                          type="button"
                          data-testid={`provider-sub-copy-${row.id}`}
                          onClick={() => {
                            void Promise.resolve(actionsRef.current.onCopy(row.cliCommand!)).then((ok) => {
                              if (ok) actionsRef.current.onNotify(t('toast.copied'));
                            });
                          }}
                        >
                          {t('settings.loginCopyCommand')}
                        </Button>
                      ) : null}
                    </div>
                  )}
                </div>
              ))}
            </Surface>
          );
        }}
      </LoadBoundary>}
    </div>
  );

  const customFormBody = (
    <div className="flex flex-col gap-4">
      {!isPage || step === 'connection' ? <>
      <SettingTwoColumn>
        <SettingField label={t('settings.customEndpointName')} htmlFor="provider-endpoint-name">
          <Input
            id="provider-endpoint-name"
            density={controlDensity}
            value={draft.name}
            placeholder={t('settings.customEndpointNamePlaceholder')}
            onChange={(event) => dispatch({ type: 'field', patch: { name: event.target.value } })}
          />
        </SettingField>
        <SettingField label={t('settings.customEndpointId')} htmlFor="provider-endpoint-id">
          <Tooltip content={t('settings.customEndpointIdLocked')} placement="top" disabled={!isEditing}>
            <Input
              id="provider-endpoint-id"
              density={controlDensity}
              value={draft.id}
              readOnly={isEditing}
              aria-readonly={isEditing}
              placeholder={derivedId || 'internal-gateway'}
              onChange={(event) => dispatch({ type: 'field', patch: { id: event.target.value } })}
              className={isEditing ? 'font-code cursor-not-allowed opacity-70' : 'font-code'}
            />
          </Tooltip>
        </SettingField>
      </SettingTwoColumn>

      <SettingField label={t('settings.customEndpointUrl')} htmlFor="provider-endpoint-url">
        <Input
          id="provider-endpoint-url"
          density={controlDensity}
          value={draft.baseUrl}
          placeholder="https://llm.internal/v1"
          onChange={(event) => dispatch({ type: 'field', patch: { baseUrl: event.target.value } })}
          className="font-code"
        />
      </SettingField>

      <SettingField
        label={t('settings.customEndpointKey')}
        htmlFor="provider-endpoint-key"
        meta={form.probe?.kind === 'ok' ? (
          <span className="text-caption text-success" role="status">
            {t('settings.providerTestOk', { count: form.probe.modelCount })}
          </span>
        ) : undefined}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-44 flex-1">
            <Input
              id="provider-endpoint-key"
              density={controlDensity}
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              value={draft.apiKey.kind === 'set' ? draft.apiKey.value : ''}
              placeholder={keyPlaceholder}
              onChange={(event) =>
                dispatch({
                  type: 'field',
                  patch: { apiKey: event.target.value ? { kind: 'set', value: event.target.value } : { kind: 'keep' } },
                })
              }
              className="pr-9 font-code"
            />
            <Tooltip
              content={showKey ? t('settings.customEndpointKeyHide') : t('settings.customEndpointKeyShow')}
              placement="top"
            >
              <button
                type="button"
                data-testid="provider-toggle-key-btn"
                aria-label={showKey ? t('settings.customEndpointKeyHide') : t('settings.customEndpointKeyShow')}
                onClick={() => setShowKey((prev) => !prev)}
                className="hf-onboard-pass-eye"
              >
                {showKey ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
              </button>
            </Tooltip>
          </div>
          {hasStoredKey && draft.apiKey.kind !== 'clear' ? (
            <Button
              variant="outline"
              density={controlDensity}
              type="button"
              data-testid="provider-clear-key-btn"
              className="shrink-0 whitespace-nowrap"
              onClick={() => dispatch({ type: 'field', patch: { apiKey: { kind: 'clear' } } })}
            >
              {t('settings.customEndpointKeyClear')}
            </Button>
          ) : null}
          <Button
            variant="outline"
            density={controlDensity}
            type="button"
            data-testid="provider-probe-btn"
            className="shrink-0 whitespace-nowrap"
            disabled={disabled || form.probePending || !draft.baseUrl.trim()}
            onClick={() => { void probe(); }}
          >
            {form.probePending ? t('settings.customEndpointTesting') : t('settings.customEndpointTest')}
          </Button>
        </div>
      </SettingField>

      {form.probe && form.probe.kind !== 'ok' ? (
        <ProbeLine probe={form.probe} surface={isPage ? 'card' : 'raised'} />
      ) : null}

      {isPage ? <p className="text-caption text-muted-foreground">{t('flow.manual')}</p> : null}
      </> : null}
      {!isPage || step === 'models' ? <>
      <SettingField
        label={t('settings.customEndpointModel')}
        meta={draft.models && draft.models.length > 0 ? (
          <span className="text-caption text-muted-foreground">
            {t('settings.providerModels', { count: draft.models.length })}
          </span>
        ) : undefined}
      >
        <ModelPickerField
          density={controlDensity}
          value={draft.model}
          models={isPage ? [] : draft.models ?? []}
          providerName={draft.name || draft.id}
          placeholder="gpt-5.4"
          ariaLabel={t('settings.customEndpointModel')}
          onChange={(model) => dispatch({ type: 'field', patch: { model } })}
        />
      </SettingField>

      {isPage && draft.models?.length ? <div className="flux-choice-list">
        {draft.models.map((id) => <button type="button" key={id} aria-pressed={draft.model === id}
          onClick={() => dispatch({ type: 'field', patch: { model: id } })}>
          <Server aria-hidden size={16}/><span>{id}</span>{id === draft.model ? <Check size={16} aria-hidden/> : null}
        </button>)}
      </div> : null}
      </> : null}
      {!isPage || step === 'assign' ? <>
      {!isEditing && bots.length > 0 ? (
        <div
          role="group"
          aria-labelledby="custom-endpoint-apply-to"
          className="flex min-w-0 flex-col gap-2"
        >
          <div className="flex items-center justify-between gap-3">
            <span id="custom-endpoint-apply-to" className="text-aux text-muted-foreground">
              {t('settings.customEndpointApplyTo')}
            </span>
            <span className="shrink-0 text-caption text-muted-foreground">
              {t('settings.customEndpointApplyToCount', {
                selected: form.selectedProfiles.length,
                total: bots.length,
              })}
            </span>
          </div>
          <Surface
            level={isPage ? 'flat' : 'raised'}
            padding="none"
            bordered={false}
            specular={false}
            className={isPage ? undefined : 'px-3 py-2'}
          >
            <FanOutMemberList pageDensity={isPage ? controlDensity : undefined} disabled={disabled}
              bots={bots}
              selected={form.selectedProfiles}
              onToggle={(profile) => dispatch({ type: 'toggleProfile', profile })}
            />
          </Surface>
          {form.selectedProfiles.length === 0 ? (
            <p className="text-caption text-warning" role="alert">
              {t('settings.customEndpointApplyToEmpty')}
            </p>
          ) : null}
        </div>
      ) : null}

      {!isEditing ? (
        <Surface
          level={isPage ? 'flat' : 'raised'}
          padding="none" bordered={false} specular={false}
          className="flex min-h-16 items-center justify-between gap-3 px-3 py-2"
        >
          <label
            htmlFor="custom-endpoint-make-default"
            className="cursor-pointer text-body text-foreground"
          >
            {t('settings.customEndpointSetDefaultForBots')}
          </label>
          <Switch
            id="custom-endpoint-make-default"
            density={controlDensity}
            data-testid="custom-endpoint-make-default-switch"
            checked={form.makeDefault}
            disabled={disabled}
            onCheckedChange={(checked) => dispatch({ type: 'setMakeDefault', makeDefault: checked })}
          />
        </Surface>
      ) : null}
      </> : null}
    </div>
  );

  if (isPage) {
    const choosing = step === 'choice';
    const connection = step === 'connection';
    const choosingModel = step === 'models';
    const editingModel = isEditing && choosingModel;
    const last = editingModel || step === 'assign';
    const title = choosing ? t('flow.method') : step === 'subscription' ? t('settings.addTabSubscription') :
      connection ? t('flow.connection') : choosingModel ? t('flow.models') : t('flow.bind');
    const stepIndex = connection ? 1 : choosingModel ? 2 : 3;
    const labels = [t('flow.connection'),t('directory.models'),t('flow.bind')].slice(0,isEditing ? 2 : 3);
    const gatewayName = snapshot.gateways?.find(g => g.id === snapshot.selectedGatewayId)?.name;
    const custom = !choosing && tab === 'custom';
    return (
      <section data-testid="provider-add-dialog" data-presentation="page" data-step={step} className="flux-flow-page flux-providers text-foreground" data-density={controlDensity}>
        <div className="flex flex-wrap items-center justify-between gap-3 empty:hidden">
          {!embeddedHeader && <Button variant="ghost" density={controlDensity} type="button" size="sm"
            disabled={disabled} data-testid="provider-step-back" onClick={goBack}>
            <ArrowLeft size={16} aria-hidden />{t('flow.back')}
          </Button>}
          {controlDensity === 'mobile' && gatewayName && <p className="truncate text-aux text-muted-foreground">{gatewayName}</p>}
        </div>
        {custom && <ol className="flex gap-2">
          {labels.map((label,index) => (
            <li key={label} aria-current={index + 1 === stepIndex ? 'step' : undefined}
              className={index < stepIndex ? 'flex flex-1 items-center gap-1 border-b-2 border-primary pb-2 text-aux text-primary'
                : 'flex flex-1 items-center gap-1 border-b-2 border-border pb-2 text-aux text-muted-foreground'}>
              {index + 1 < stepIndex ? <Check size={12} aria-hidden /> : index + 1} {label}
            </li>
          ))}
        </ol>}
        <div key={step} className="flex min-w-0 flex-col gap-5">
          <h3 className={custom ? 'sr-only' : 'text-title font-semibold'}>{loginTarget ? selected?.name ?? loginTarget.providerId : title}</h3>
          {choosing ? (
            <div className="flux-choice-list">
              <button type="button" data-testid="provider-tab-subscription" onClick={() => { setTab('subscription'); setStep('subscription'); }}>
                <User aria-hidden size={20} /><span><strong>{t('settings.addTabSubscription')}</strong><small>{t('flow.viaAccount')}</small></span><ChevronRight aria-hidden size={16} />
              </button>
              <button type="button" data-testid="provider-tab-custom" onClick={() => { setTab('custom'); setStep('connection'); }}>
                <Server aria-hidden size={20} /><span><strong>{t('settings.addTabCustom')}</strong><small>{t('flow.viaUrl')}</small></span><ChevronRight aria-hidden size={16} />
              </button>
            </div>
          ) : tab === 'subscription' ? subscriptionBody : (
            <>
              {step === 'assign' && <div className="flex min-w-0 items-center gap-3">
                <ProviderMark view={{id:draft.id,name:draft.name}} />
                <div className="min-w-0"><strong className="block truncate">{draft.name}</strong>
                  <p className="truncate text-aux text-muted-foreground">{draft.model}</p>
                </div>
              </div>}
              {customFormBody}
              {footerNoticeNode}
              {footerLeftNode}
            </>
          )}
        </div>
        {!choosing && tab === 'custom' ? (
          <div className="flux-flow-actions mt-auto">
            <Button variant="ghost" density={controlDensity} type="button" disabled={disabled} data-testid="provider-cancel-btn" onClick={closeWithCleanup}>{t('settings.cancel')}</Button>
            {last ? (
              <Button density={controlDensity} type="button" className={controlDensity === 'mobile' ? 'flex-1' : undefined} data-testid="provider-save-btn" disabled={saveDisabled} onClick={() => { void save(); }}>
                {form.savePending ? t('settings.customEndpointSaving') : t('settings.customEndpointSave')}
              </Button>
            ) : (
              <Button density={controlDensity} type="button" className={controlDensity === 'mobile' ? 'flex-1' : undefined} data-testid={connection ? 'provider-next-model' : 'provider-next-bots'}
                disabled={disabled || form.probePending || (connection ? keyMissing || !draft.name.trim() || !draft.baseUrl.trim() : !draft.model.trim())}
                onClick={() => { setShowKey(false); setStep(connection ? 'models' : 'assign'); }}>
                {t('flow.next')}<ArrowRight aria-hidden size={16} />
              </Button>
            )}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next) closeWithCleanup();
      }}
      onClose={closeWithCleanup}
      portal={false}
      size="xl"
      maxHeight="md"
      data-testid="provider-add-dialog"
      title={isEditing ? t('settings.editTitle') : t('settings.addTitle')}
      srDescription={headerHint}
      subHeader={subHeaderTabs}
      footerNotice={footerNoticeNode}
      footerLeft={footerLeftNode}
      footer={
        tab === 'custom' ? (
          <>
            <Button variant="ghost" size="sm" type="button" data-testid="provider-cancel-btn" onClick={closeWithCleanup}>
              {t('settings.cancel')}
            </Button>
            <Button
              size="sm"
              type="button"
              data-testid="provider-save-btn"
              disabled={saveDisabled}
              onClick={() => { void save(); }}
            >
              {form.savePending ? t('settings.customEndpointSaving') : t('settings.customEndpointSave')}
            </Button>
          </>
        ) : undefined
      }
    >
      {tab === 'subscription' ? subscriptionBody : customFormBody}
    </ModalShell>
  );
}
