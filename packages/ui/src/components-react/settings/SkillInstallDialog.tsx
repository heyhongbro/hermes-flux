import * as React from 'react';
import { Check, Download, Search } from 'lucide-react';
import {
  compareGatewaySemver,
  coreT,
  sanitizeCapabilityNoticeText,
  type CapabilityFeedbackDescriptor,
  type ClassifiedSkillsError,
  type SkillHubSearchResult,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Surface } from '../primitives/Surface.js';
import { CapabilityNotice } from '../patterns/CapabilityNotice.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { ModalShell } from '../patterns/ModalShell.js';
import type { SettingsActionResult } from './settingsModel.js';

/**
 * 技能市场检索与安装弹窗（BOT 能力矩阵与扩展页共用）。
 *
 * 【设计意图 (Why)】
 *   网关支持 `skills.manage` 的 `browse` / `search` / `install` 与 `skills.reload`。
 *   通过独立二级弹窗承载浏览、关键词搜索、翻页与安装反馈，避免把市场浏览列表塞进
 *   主配置表格造成信息过载。
 *
 * 【约束与规则 (Rules)】
 *   1. 使用 `Dialog` 原语 + `portal={false}` + `max-h-modal-md`；
 *   2. 维护本次弹窗会话内新安装的技能集合，安装成功即刻切换为"已安装"不可重复触发；
 *   3. 所有文案走 `t()`，滚动区使用 `scrollbar-thin`。
 */

export interface SkillInstallDialogProps {
  open: boolean;
  presentation?: 'dialog' | 'page';
  pageDensity?: 'desktop' | 'mobile';
  gatewayId?: string;
  gatewayVersion?: string | null;
  targetProfile: string;
  installedNames: ReadonlySet<string>;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
  onSearchSkills?: (
    profile: string,
    query: string,
    page?: number,
  ) => Promise<{
    ok: boolean;
    data?: SkillHubSearchResult;
    message?: string;
    skillsError?: ClassifiedSkillsError;
  }>;
  onInstallSkill?: (profile: string, name: string) => Promise<SettingsActionResult>;
  onNotify: (message: string) => void;
}

export function buildSkillsCapabilityNotice(
  skillsError?: ClassifiedSkillsError,
  context?: { gatewayId?: string; currentVersion?: string | null },
): CapabilityFeedbackDescriptor | undefined {
  if (!skillsError || skillsError.kind === 'other') return undefined;
  const gatewayId = context?.gatewayId?.trim() || 'default';
  const currentVersion = context?.currentVersion?.trim() || null;

  if (skillsError.kind === 'hub-source-deprecated') {
    const sourceLabel =
      skillsError.deprecatedSource === 'clawhub'
        ? 'ClawHub'
        : skillsError.deprecatedSource === 'skills.sh'
          ? 'skills.sh'
          : 'hub';
    return {
      capabilityId: 'skillsRevoked',
      gatewayId,
      reason: 'backend-disabled',
      currentVersion,
      minRequiredVersion: null,
      upgradeHint: null,
      titleKey: 'capability.backendDisabledTitle',
      bodyKey: 'skills.hubDeprecated',
      actionKind: 'none',
      preserveDrafts: true,
      detail: sourceLabel,
      message: coreT('skills.hubDeprecated', { source: sourceLabel }),
    };
  }

  const safeMessage = sanitizeCapabilityNoticeText(skillsError.userMessage) || skillsError.userMessage;

  if (skillsError.kind === 'method-unsupported') {
    const cmp0216 = compareGatewaySemver(currentVersion, '0.21.6');
    const isBelowMethodIntro = cmp0216 !== null && cmp0216 < 0;
    return {
      capabilityId: 'skillsManage',
      gatewayId,
      reason: isBelowMethodIntro ? 'low-gateway-version' : 'backend-disabled',
      currentVersion,
      minRequiredVersion: isBelowMethodIntro ? '0.21.6' : null,
      upgradeHint: isBelowMethodIntro ? 'hermes update' : null,
      titleKey: isBelowMethodIntro ? 'capability.lowVersionTitle' : 'capability.backendDisabledTitle',
      bodyKey: isBelowMethodIntro ? 'capability.lowVersionBody' : 'capability.backendDisabledBody',
      actionKind: isBelowMethodIntro ? 'upgrade-guide' : 'none',
      preserveDrafts: true,
      detail: safeMessage,
      message: safeMessage,
    };
  }

  return {
    capabilityId: 'skillsRevoked',
    gatewayId,
    reason: 'backend-disabled',
    currentVersion,
    minRequiredVersion: null,
    upgradeHint: null,
    titleKey: 'capability.backendDisabledTitle',
    bodyKey: 'capability.backendDisabledBody',
    actionKind: 'none',
    preserveDrafts: true,
    detail: safeMessage,
    message: safeMessage,
  };
}

const EMPTY_SEARCH_RESULT: SkillHubSearchResult = { rows: [], page: 1, totalPages: 1, total: 0 };
const EMPTY_INSTALLED_SET: ReadonlySet<string> = new Set();

export function SkillInstallDialog({
  open,
  presentation = 'dialog',
  pageDensity = 'mobile',
  gatewayId,
  gatewayVersion,
  targetProfile,
  installedNames,
  onClose,
  onBusyChange,
  onSearchSkills,
  onInstallSkill,
  onNotify,
}: SkillInstallDialogProps): React.ReactElement | null {
  const isPage = presentation === 'page';
  const controlDensity = isPage ? pageDensity : 'desktop';
  const normalizedProfile = targetProfile.trim() || 'default';
  const scopeKey = `${gatewayId?.trim() || 'default'}::${normalizedProfile}`;
  const [queryState, setQueryState] = React.useState<{ profile: string; value: string }>(() => ({
    profile: normalizedProfile,
    value: '',
  }));
  const effectiveQuery = queryState.profile === normalizedProfile ? queryState.value : '';
  const [page, setPage] = React.useState(1);
  const [state, setState] = React.useState<{
    scopeKey: string;
    loading: boolean;
    data: SkillHubSearchResult;
    error?: string;
    capabilityNotice?: CapabilityFeedbackDescriptor;
  }>({
    scopeKey,
    loading: false,
    data: EMPTY_SEARCH_RESULT,
  });
  const [installingState, setInstallingId] = React.useState<{
    scopeKey: string;
    skillRef: string;
  } | null>(null);
  const [sessionInstalled, setSessionInstalled] = React.useState<{
    scopeKey: string;
    names: Set<string>;
  }>(() => ({ scopeKey, names: new Set() }));
  const mountedRef = React.useRef(true);
  const seqRef = React.useRef(0);
  const wasOpenRef = React.useRef(false);
  const liveScopeKeyRef = React.useRef(scopeKey);
  liveScopeKeyRef.current = scopeKey;
  const effectScopeKeyRef = React.useRef(scopeKey);
  const effectProfileRef = React.useRef(normalizedProfile);
  const queryRef = React.useRef(effectiveQuery);
  queryRef.current = effectiveQuery;
  const onBusyChangeRef = React.useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const busyRef = React.useRef(false);
  const installSeqRef = React.useRef(0);
  const notifyBusy = React.useCallback((next: boolean): void => {
    if (busyRef.current === next) return;
    busyRef.current = next;
    onBusyChangeRef.current?.(next);
  }, []);

  const runSearch = React.useCallback(
    async (nextQuery: string, nextPage: number) => {
      if (!onSearchSkills) return;
      const targetScope = liveScopeKeyRef.current;
      const seq = ++seqRef.current;
      setState((prev) => ({
        scopeKey: targetScope,
        loading: true,
        data: prev.scopeKey === targetScope ? prev.data : EMPTY_SEARCH_RESULT,
        error: undefined,
        capabilityNotice: undefined,
      }));
      try {
        const result = await onSearchSkills(targetProfile, nextQuery, nextPage);
        if (!mountedRef.current || seq !== seqRef.current || liveScopeKeyRef.current !== targetScope) {
          return;
        }
        if (!result.ok || !result.data) {
          const notice = buildSkillsCapabilityNotice(result.skillsError, {
            gatewayId,
            currentVersion: gatewayVersion,
          });
          const safeError = sanitizeCapabilityNoticeText(result.message) || t('settings.loadFailed');
          setState((prev) => ({
            scopeKey: targetScope,
            loading: false,
            data: prev.scopeKey === targetScope ? prev.data : EMPTY_SEARCH_RESULT,
            error: notice ? undefined : safeError,
            capabilityNotice: notice,
          }));
          return;
        }
        setPage(result.data.page);
        setState({ scopeKey: targetScope, loading: false, data: result.data });
      } catch (err) {
        if (!mountedRef.current || seq !== seqRef.current || liveScopeKeyRef.current !== targetScope) {
          return;
        }
        const safeError =
          sanitizeCapabilityNoticeText(err instanceof Error ? err.message : undefined) ||
          t('settings.loadFailed');
        setState((prev) => ({
          scopeKey: targetScope,
          loading: false,
          data: prev.scopeKey === targetScope ? prev.data : EMPTY_SEARCH_RESULT,
          error: safeError,
        }));
      }
    },
    [onSearchSkills, targetProfile, gatewayId, gatewayVersion],
  );

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      installSeqRef.current += 1;
      notifyBusy(false);
    };
  }, [notifyBusy]);

  React.useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      seqRef.current += 1;
      installSeqRef.current += 1;
      setQueryState({ profile: normalizedProfile, value: '' });
      setInstallingId(null);
      notifyBusy(false);
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      effectScopeKeyRef.current = scopeKey;
      effectProfileRef.current = normalizedProfile;
      setQueryState({ profile: normalizedProfile, value: '' });
      setPage(1);
      setSessionInstalled({ scopeKey, names: new Set() });
      setInstallingId(null);
      notifyBusy(false);
      setState({
        scopeKey,
        loading: Boolean(onSearchSkills),
        data: EMPTY_SEARCH_RESULT,
      });
      void runSearch('', 1);
      return;
    }
    if (effectScopeKeyRef.current !== scopeKey) {
      const isSameProfile = effectProfileRef.current === normalizedProfile;
      effectScopeKeyRef.current = scopeKey;
      effectProfileRef.current = normalizedProfile;
      seqRef.current += 1;
      installSeqRef.current += 1;
      setPage(1);
      setSessionInstalled({ scopeKey, names: new Set() });
      setInstallingId(null);
      notifyBusy(false);
      if (!isSameProfile) {
        setQueryState({ profile: normalizedProfile, value: '' });
        queryRef.current = '';
      }
      setState({
        scopeKey,
        loading: Boolean(onSearchSkills),
        data: EMPTY_SEARCH_RESULT,
        error: undefined,
        capabilityNotice: undefined,
      });
      void runSearch(isSameProfile ? queryRef.current : '', 1);
    }
  }, [open, scopeKey, normalizedProfile, onSearchSkills, runSearch, notifyBusy]);

  if (!open) return null;

  const isScopeSynced = state.scopeKey === scopeKey;
  const effectiveLoading = !isScopeSynced || state.loading;
  const data = isScopeSynced ? state.data : EMPTY_SEARCH_RESULT;
  const visibleError = isScopeSynced ? state.error : undefined;
  const visibleCapabilityNotice = isScopeSynced ? state.capabilityNotice : undefined;
  const visibleSessionInstalled =
    sessionInstalled.scopeKey === scopeKey ? sessionInstalled.names : EMPTY_INSTALLED_SET;
  const installingId =
    installingState && installingState.scopeKey === scopeKey ? installingState.skillRef : null;

  const handleInstall = async (
    skillRef: string,
    displayName: string,
    rowScopeKey: string,
  ): Promise<void> => {
    if (
      !onInstallSkill ||
      installingId ||
      effectiveLoading ||
      rowScopeKey !== scopeKey ||
      rowScopeKey !== liveScopeKeyRef.current
    ) {
      return;
    }
    const targetScope = rowScopeKey;
    const installSeq = ++installSeqRef.current;
    setInstallingId({ scopeKey: targetScope, skillRef });
    notifyBusy(true);
    try {
      const result = await onInstallSkill(targetProfile, skillRef);
      if (
        !mountedRef.current ||
        installSeq !== installSeqRef.current ||
        liveScopeKeyRef.current !== targetScope
      ) {
        return;
      }
      if (!result.ok) {
        const notice = buildSkillsCapabilityNotice(result.skillsError, {
          gatewayId,
          currentVersion: gatewayVersion,
        });
        const safeError = sanitizeCapabilityNoticeText(result.message) || t('settings.loadFailed');
        setState((prev) => ({
          scopeKey: targetScope,
          loading: false,
          data: prev.scopeKey === targetScope ? prev.data : EMPTY_SEARCH_RESULT,
          error: notice ? undefined : t('bot.skillInstallFailed', { message: safeError }),
          capabilityNotice: notice,
        }));
        return;
      }
      setSessionInstalled((prev) => {
        const next = new Set(prev.scopeKey === targetScope ? prev.names : undefined);
        next.add(skillRef);
        next.add(displayName);
        return { scopeKey: targetScope, names: next };
      });
      onNotify(t('bot.skillInstalled', { name: displayName }));
    } catch (err) {
      if (
        !mountedRef.current ||
        installSeq !== installSeqRef.current ||
        liveScopeKeyRef.current !== targetScope
      ) {
        return;
      }
      const safeError =
        sanitizeCapabilityNoticeText(err instanceof Error ? err.message : undefined) ||
        t('settings.loadFailed');
      setState((prev) => ({
        scopeKey: targetScope,
        loading: false,
        data: prev.scopeKey === targetScope ? prev.data : EMPTY_SEARCH_RESULT,
        error: t('bot.skillInstallFailed', { message: safeError }),
      }));
    } finally {
      if (
        mountedRef.current &&
        liveScopeKeyRef.current === targetScope &&
        installSeq === installSeqRef.current
      ) {
        setInstallingId(null);
        notifyBusy(false);
      }
    }
  };

  const searchForm = (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void runSearch(effectiveQuery, 1);
      }}
    >
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
        <Input
          size={isPage ? 'default' : 'sm'}
          density={controlDensity}
          disabled={Boolean(installingId)}
          value={effectiveQuery}
          onChange={(event) => setQueryState({ profile: normalizedProfile, value: event.target.value })}
          placeholder={t('bot.skillHubSearchPlaceholder')}
          aria-label={t('bot.skillHubSearchPlaceholder')}
          className="pl-8"
        />
      </div>
      <Button
        type="submit"
        variant="outline"
        size={isPage ? 'default' : 'sm'}
        density={controlDensity}
        disabled={effectiveLoading || Boolean(installingId)}
      >
        {t('bot.skillHubSearchAction')}
      </Button>
    </form>
  );

  const pagerControls = data.totalPages > 1 ? (
    <div className="flex items-center justify-between gap-2">
      <Button
        type="button"
        variant="outline"
        size={isPage ? 'sm' : 'xs'}
        density={controlDensity}
        disabled={effectiveLoading || Boolean(installingId) || page <= 1}
        onClick={() => {
          void runSearch(effectiveQuery, page - 1);
        }}
      >
        {t('bot.skillHubPrev')}
      </Button>
      <span className="font-code text-caption text-muted-foreground">
        {t('bot.skillHubPage', { page, total: data.totalPages })}
      </span>
      <Button
        type="button"
        variant="outline"
        size={isPage ? 'sm' : 'xs'}
        density={controlDensity}
        disabled={effectiveLoading || Boolean(installingId) || page >= data.totalPages}
        onClick={() => {
          void runSearch(effectiveQuery, page + 1);
        }}
      >
        {t('bot.skillHubNext')}
      </Button>
    </div>
  ) : undefined;

  const listBody = (
    <div className="flex flex-col gap-3">
      {visibleCapabilityNotice ? (
        <CapabilityNotice
          feedback={visibleCapabilityNotice}
          density={controlDensity}
          testId="skill-hub-capability-notice"
          onAction={
            visibleCapabilityNotice.actionKind === 'upgrade-guide'
              ? () => {
                  const cmd = visibleCapabilityNotice.upgradeHint || 'hermes update';
                  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(cmd).catch(() => {
                      // gate-degrade: 非安全上下文剪贴板受限时回退至通知提示
                    });
                  }
                  onNotify(cmd);
                }
              : undefined
          }
          onDismiss={() => setState((prev) => ({ ...prev, capabilityNotice: undefined }))}
        />
      ) : null}
      {visibleError ? (
        <Surface
          level={isPage ? 'card' : 'raised'}
          padding="none"
          bordered={isPage}
          specular={isPage}
          role="alert"
          className="px-3 py-2"
        >
          <p className="text-caption text-destructive">{visibleError}</p>
        </Surface>
      ) : null}

      {effectiveLoading ? (
        isPage ? (
          <Surface level="card" padding="normal" bordered>
            <p className="py-8 text-center text-caption text-muted-foreground">{t('bot.skillHubLoading')}</p>
          </Surface>
        ) : (
          <p className="py-8 text-center text-caption text-muted-foreground">{t('bot.skillHubLoading')}</p>
        )
      ) : data.rows.length === 0 ? (
        visibleCapabilityNotice || visibleError ? null : isPage ? (
          <Surface level="card" padding="normal" bordered>
            <EmptyState size="compact" title={t('bot.skillHubEmpty')} />
          </Surface>
        ) : (
          <EmptyState size="compact" title={t('bot.skillHubEmpty')} />
        )
      ) : (
        <Surface
          level={isPage ? 'card' : 'raised'}
          padding="none"
          bordered={isPage}
          specular={isPage}
          className={cn('flex shrink-0 flex-col overflow-hidden', !isPage && 'rounded-panel')}
        >
          {data.rows.map((row) => {
            const refId = row.identifier || row.name;
            const installed =
              row.installed ||
              installedNames.has(row.name) ||
              (row.identifier ? installedNames.has(row.identifier) : false) ||
              visibleSessionInstalled.has(row.name) ||
              visibleSessionInstalled.has(refId);
            const busyHere = installingId === refId;
            return (
              <div
                key={refId}
                className="flex items-center justify-between gap-4 border-b border-border-subtle px-4 py-3 last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-code text-body font-medium text-foreground">{row.name}</span>
                    {row.source ? <Badge variant="secondary" className="text-micro">{row.source}</Badge> : null}
                  </div>
                  {row.description ? (
                    <p className="mt-1 text-caption text-muted-foreground">{row.description}</p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size={isPage ? 'sm' : 'xs'}
                  density={controlDensity}
                  variant={installed ? 'ghost' : 'outline'}
                  disabled={installed || effectiveLoading || Boolean(installingId) || !onInstallSkill}
                  onClick={() => {
                    void handleInstall(refId, row.name, scopeKey);
                  }}
                >
                  {installed ? (
                    <>
                      <Check aria-hidden="true" className="size-3" />
                      {t('bot.skillAlreadyInstalled')}
                    </>
                  ) : busyHere ? (
                    t('bot.skillInstalling')
                  ) : (
                    <>
                      <Download aria-hidden="true" className="size-3" />
                      {t('bot.skillInstallAction')}
                    </>
                  )}
                </Button>
              </div>
            );
          })}
        </Surface>
      )}
    </div>
  );

  if (isPage) {
    return (
      <div
        className="hf-nav-push flex flex-col gap-4 pb-6"
        data-skill-install-dialog="true"
        data-skill-install-scroll="true"
        data-presentation="page"
      >
        <p className="text-caption text-muted-foreground">{t('bot.skillHubDesc')}</p>
        {searchForm}
        {listBody}
        {pagerControls}
        <Button
          type="button"
          variant="outline"
          density={controlDensity}
          disabled={Boolean(installingId)}
          onClick={onClose}
          fullWidth
        >
          {t('settings.close')}
        </Button>
      </div>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next && !installingId) onClose();
      }}
      onClose={onClose}
      closeDisabled={Boolean(installingId)}
      portal={false}
      size="2xl"
      maxHeight="md"
      contentDataAttrs={{ 'data-skill-install-dialog': 'true' }}
      bodyDataAttrs={{ 'data-skill-install-scroll': 'true' }}
      title={t('bot.skillHubTitle')}
      description={t('bot.skillHubDesc')}
      subHeader={searchForm}
      footerLeft={pagerControls}
      footer={
        <Button type="button" variant="ghost" size="sm" disabled={Boolean(installingId)} onClick={onClose}>
          {t('settings.close')}
        </Button>
      }
    >
      {listBody}
    </ModalShell>
  );
}
