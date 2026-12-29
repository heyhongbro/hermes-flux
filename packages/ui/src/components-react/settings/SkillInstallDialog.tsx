import * as React from 'react';
import { Check, Download, Search } from 'lucide-react';
import {
  compareGatewaySemver,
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
      actionKind: 'none',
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
  const scopeKey = `${gatewayId?.trim() || 'default'}::${targetProfile.trim() || 'default'}`;
  const [query, setQuery] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [state, setState] = React.useState<{
    loading: boolean;
    data: SkillHubSearchResult;
    error?: string;
    capabilityNotice?: CapabilityFeedbackDescriptor;
  }>({
    loading: false,
    data: { rows: [], page: 1, totalPages: 1, total: 0 },
  });
  const [installingId, setInstallingId] = React.useState<string | null>(null);
  const [sessionInstalled, setSessionInstalled] = React.useState<Set<string>>(() => new Set());
  const seqRef = React.useRef(0);
  const wasOpenRef = React.useRef(false);
  const scopeKeyRef = React.useRef(scopeKey);
  const queryRef = React.useRef(query);
  queryRef.current = query;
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
      const targetScope = scopeKeyRef.current;
      const seq = ++seqRef.current;
      setState((prev) => ({ ...prev, loading: true, error: undefined, capabilityNotice: undefined }));
      try {
        const result = await onSearchSkills(targetProfile, nextQuery, nextPage);
        if (seq !== seqRef.current || scopeKeyRef.current !== targetScope) return;
        if (!result.ok || !result.data) {
          const notice = buildSkillsCapabilityNotice(result.skillsError, {
            gatewayId,
            currentVersion: gatewayVersion,
          });
          const safeError = sanitizeCapabilityNoticeText(result.message) || t('settings.loadFailed');
          setState((prev) => ({
            ...prev,
            loading: false,
            error: notice ? undefined : safeError,
            capabilityNotice: notice,
          }));
          return;
        }
        setPage(result.data.page);
        setState({ loading: false, data: result.data });
      } catch (err) {
        if (seq !== seqRef.current || scopeKeyRef.current !== targetScope) return;
        const safeError =
          sanitizeCapabilityNoticeText(err instanceof Error ? err.message : undefined) ||
          t('settings.loadFailed');
        setState((prev) => ({
          ...prev,
          loading: false,
          error: safeError,
        }));
      }
    },
    [onSearchSkills, targetProfile, gatewayId, gatewayVersion],
  );

  React.useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      seqRef.current += 1;
      installSeqRef.current += 1;
      setInstallingId(null);
      notifyBusy(false);
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      scopeKeyRef.current = scopeKey;
      setQuery('');
      setPage(1);
      setSessionInstalled(new Set());
      setInstallingId(null);
      notifyBusy(false);
      setState({
        loading: Boolean(onSearchSkills),
        data: { rows: [], page: 1, totalPages: 1, total: 0 },
      });
      void runSearch('', 1);
      return;
    }
    if (scopeKeyRef.current !== scopeKey) {
      scopeKeyRef.current = scopeKey;
      seqRef.current += 1;
      installSeqRef.current += 1;
      setPage(1);
      setSessionInstalled(new Set());
      setInstallingId(null);
      notifyBusy(false);
      setState({
        loading: Boolean(onSearchSkills),
        data: { rows: [], page: 1, totalPages: 1, total: 0 },
        error: undefined,
        capabilityNotice: undefined,
      });
      void runSearch(queryRef.current, 1);
    }
  }, [open, scopeKey, onSearchSkills, runSearch, notifyBusy]);

  React.useEffect(() => () => {
    seqRef.current += 1;
    installSeqRef.current += 1;
    notifyBusy(false);
  }, []);

  if (!open) return null;

  const handleInstall = async (skillRef: string, displayName: string): Promise<void> => {
    if (!onInstallSkill || installingId || state.loading) return;
    const targetScope = scopeKeyRef.current;
    const installSeq = ++installSeqRef.current;
    setInstallingId(skillRef);
    notifyBusy(true);
    try {
      const result = await onInstallSkill(targetProfile, skillRef);
      if (installSeq !== installSeqRef.current || scopeKeyRef.current !== targetScope) return;
      if (!result.ok) {
        const notice = buildSkillsCapabilityNotice(result.skillsError, {
          gatewayId,
          currentVersion: gatewayVersion,
        });
        const safeError = sanitizeCapabilityNoticeText(result.message) || t('settings.loadFailed');
        setState((prev) => ({
          ...prev,
          error: notice ? undefined : t('bot.skillInstallFailed', { message: safeError }),
          capabilityNotice: notice,
        }));
        return;
      }
      setSessionInstalled((prev) => {
        const next = new Set(prev);
        next.add(skillRef);
        next.add(displayName);
        return next;
      });
      onNotify(t('bot.skillInstalled', { name: displayName }));
    } catch (err) {
      if (installSeq !== installSeqRef.current || scopeKeyRef.current !== targetScope) return;
      const safeError =
        sanitizeCapabilityNoticeText(err instanceof Error ? err.message : undefined) ||
        t('settings.loadFailed');
      setState((prev) => ({
        ...prev,
        error: t('bot.skillInstallFailed', { message: safeError }),
      }));
    } finally {
      setInstallingId(null);
      if (installSeq === installSeqRef.current && scopeKeyRef.current === targetScope) {
        notifyBusy(false);
      }
    }
  };

  const { data } = state;

  const searchForm = (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void runSearch(query, 1);
      }}
    >
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
        <Input
          size={isPage ? 'default' : 'sm'}
          density={controlDensity}
          disabled={Boolean(installingId)}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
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
        disabled={state.loading || Boolean(installingId)}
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
        disabled={state.loading || Boolean(installingId) || page <= 1}
        onClick={() => {
          void runSearch(query, page - 1);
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
        disabled={state.loading || Boolean(installingId) || page >= data.totalPages}
        onClick={() => {
          void runSearch(query, page + 1);
        }}
      >
        {t('bot.skillHubNext')}
      </Button>
    </div>
  ) : undefined;

  const listBody = (
    <div className="flex flex-col gap-3">
      {state.capabilityNotice ? (
        <CapabilityNotice
          feedback={state.capabilityNotice}
          density={controlDensity}
          testId="skill-hub-capability-notice"
          onDismiss={() => setState((prev) => ({ ...prev, capabilityNotice: undefined }))}
        />
      ) : null}
      {state.error ? (
        <Surface
          level={isPage ? 'card' : 'raised'}
          padding="none"
          bordered={isPage}
          specular={isPage}
          role="alert"
          className="px-3 py-2"
        >
          <p className="text-caption text-destructive">{state.error}</p>
        </Surface>
      ) : null}

      {state.loading ? (
        isPage ? (
          <Surface level="card" padding="normal" bordered>
            <p className="py-8 text-center text-caption text-muted-foreground">{t('bot.skillHubLoading')}</p>
          </Surface>
        ) : (
          <p className="py-8 text-center text-caption text-muted-foreground">{t('bot.skillHubLoading')}</p>
        )
      ) : data.rows.length === 0 ? (
        isPage ? (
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
              sessionInstalled.has(row.name) ||
              sessionInstalled.has(refId);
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
                  disabled={installed || state.loading || Boolean(installingId) || !onInstallSkill}
                  onClick={() => {
                    void handleInstall(refId, row.name);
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
