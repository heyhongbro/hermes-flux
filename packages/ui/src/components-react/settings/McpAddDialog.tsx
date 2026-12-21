import * as React from 'react';
import { Check, Plus, RefreshCw, Search } from 'lucide-react';
import {
  validateAndBuildMcpAddParams,
  type McpCatalogItem,
  type McpServerAddDraft,
  type McpServerAddRpcParams,
  type McpTransportKind,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Surface } from '../primitives/Surface.js';
import { Textarea } from '../primitives/Textarea.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SettingField } from './SettingRow.js';
import type { SettingsActionResult } from './settingsModel.js';

/**
 * 新增 MCP 服务器弹窗（预设目录 + 自定义 stdio / HTTP 配置）。
 *
 * 【设计意图 (Why)】
 *   「BOT 能力矩阵」与「设置 › 扩展」共用这一个弹窗组件（禁止双标实现）。
 *   所有参数解析、环境变量行检验与 URL 合法性检验全部交由 `@hermes-flux/core`
 *   的纯函数 `validateAndBuildMcpAddParams` 完成，弹窗只承载受控草稿与反馈。
 *
 * 【约束与规则 (Rules)】
 *   1. 使用 `Dialog` 原语 + `portal={false}` + `max-h-modal-md` 约束弹窗高度；
 *   2. 所有文案走 `t()`，严禁裸色字面量与非整数网格间距；
 *   3. 预设添加与自定义提交共享同一条成功关闭 + 失败保窗规则（不丢失已填表单）。
 */

export interface McpAddDialogProps {
  open: boolean;
  presentation?: 'dialog' | 'page';
  pageDensity?: 'desktop' | 'mobile';
  targetProfile: string;
  targetLabel: string;
  installedNames: ReadonlySet<string>;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
  onFetchCatalog?: (
    profile: string,
  ) => Promise<{ ok: boolean; items: McpCatalogItem[]; message?: string }>;
  onAddServer?: (
    profile: string,
    params: Omit<McpServerAddRpcParams, 'profile'>,
  ) => Promise<SettingsActionResult & { name?: string }>;
  onNotify: (message: string) => void;
}

const INITIAL_DRAFT: McpServerAddDraft = {
  mode: 'preset',
  name: '',
  preset: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  envText: '',
  url: '',
  bearerToken: '',
};

function resolveValidationMessage(
  reason: 'nameRequired' | 'nameInvalid' | 'presetRequired' | 'commandRequired' | 'urlRequired' | 'urlInvalid' | 'envInvalid',
  invalidLine?: string,
): string {
  switch (reason) {
    case 'nameRequired':
      return t('bot.mcpErrNameRequired');
    case 'nameInvalid':
      return t('bot.mcpErrNameInvalid');
    case 'presetRequired':
      return t('bot.mcpErrPresetRequired');
    case 'commandRequired':
      return t('bot.mcpErrCommandRequired');
    case 'urlRequired':
      return t('bot.mcpErrUrlRequired');
    case 'urlInvalid':
      return t('bot.mcpErrUrlInvalid');
    case 'envInvalid':
      return t('bot.mcpErrEnvInvalid', { line: invalidLine ?? '' });
  }
}

export function McpAddDialog({
  open,
  presentation = 'dialog',
  pageDensity = 'mobile',
  targetProfile,
  targetLabel,
  installedNames,
  onClose,
  onBusyChange,
  onFetchCatalog,
  onAddServer,
  onNotify,
}: McpAddDialogProps): React.ReactElement | null {
  const isPage = presentation === 'page';
  const controlDensity = isPage ? pageDensity : 'desktop';
  const [draft, setDraft] = React.useState<McpServerAddDraft>(INITIAL_DRAFT);
  const [catalogQuery, setCatalogQuery] = React.useState('');
  const [catalog, setCatalog] = React.useState<{ loading: boolean; items: McpCatalogItem[]; error?: string }>({
    loading: false,
    items: [],
  });
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const loadSeqRef = React.useRef(0);
  const submitSeqRef = React.useRef(0);
  const onBusyChangeRef = React.useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const busyRef = React.useRef(false);
  const notifyBusy = React.useCallback((next: boolean): void => {
    if (busyRef.current === next) return;
    busyRef.current = next;
    onBusyChangeRef.current?.(next);
  }, []);

  const fetchCatalog = React.useCallback(async () => {
    if (!onFetchCatalog) return;
    const seq = ++loadSeqRef.current;
    setCatalog((prev) => ({ ...prev, loading: true, error: undefined }));
    try {
      const result = await onFetchCatalog(targetProfile);
      if (seq !== loadSeqRef.current) return;
      if (!result.ok) {
        setCatalog({ loading: false, items: [], error: result.message || t('settings.loadFailed') });
        return;
      }
      setCatalog({ loading: false, items: Array.isArray(result.items) ? result.items : [] });
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setCatalog({
        loading: false,
        items: [],
        error: err instanceof Error && err.message ? err.message : t('settings.loadFailed'),
      });
    }
  }, [onFetchCatalog, targetProfile]);

  React.useEffect(() => {
    if (!open) {
      loadSeqRef.current += 1;
      submitSeqRef.current += 1;
      setSubmitting(false);
      notifyBusy(false);
      return;
    }
    setDraft(INITIAL_DRAFT);
    setCatalogQuery('');
    setError(undefined);
    setSubmitting(false);
    notifyBusy(false);
    void fetchCatalog();
  }, [open, fetchCatalog]);

  React.useEffect(() => () => {
    loadSeqRef.current += 1;
    submitSeqRef.current += 1;
    notifyBusy(false);
  }, []);

  if (!open) return null;

  const filteredCatalog = (catalog.items ?? []).filter((item) => {
    const q = catalogQuery.trim().toLowerCase();
    if (!q) return true;
    return item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q);
  });

  const submitDraft = async (nextDraft: McpServerAddDraft): Promise<void> => {
    if (!onAddServer || submitting) return;
    const validated = validateAndBuildMcpAddParams(nextDraft);
    if (!validated.ok) {
      setError(resolveValidationMessage(validated.reason, validated.invalidLine));
      return;
    }
    const seq = ++submitSeqRef.current;
    setSubmitting(true);
    notifyBusy(true);
    setError(undefined);
    const { profile: _ignored, ...rest } = validated.params;
    try {
      const result = await onAddServer(targetProfile, rest);
      if (seq !== submitSeqRef.current) return;
      if (!result.ok) {
        setError(t('bot.mcpAddFailed', { message: result.message || t('settings.loadFailed') }));
        return;
      }
      notifyBusy(false);
      onNotify(t('bot.mcpAdded', { name: result.name || validated.params.name }));
      onClose();
    } catch (err) {
      if (seq !== submitSeqRef.current) return;
      setError(
        t('bot.mcpAddFailed', {
          message: err instanceof Error && err.message ? err.message : t('settings.loadFailed'),
        }),
      );
    } finally {
      setSubmitting(false);
      if (seq === submitSeqRef.current) {
        notifyBusy(false);
      }
    }
  };

  const selectPreset = (item: McpCatalogItem): void => {
    setError(undefined);
    if (item.requires.length === 0) {
      void submitDraft({
        ...INITIAL_DRAFT,
        mode: 'preset',
        name: item.name,
        preset: item.name,
      });
      return;
    }
    setDraft((prev) => ({
      ...prev,
      mode: 'preset',
      preset: item.name,
      name: prev.preset === item.name && prev.name ? prev.name : item.name,
      bearerToken: '',
    }));
  };

  const selectedPreset = catalog.items.find((item) => item.name === draft.preset) ?? null;

  const subHeaderContent = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <SegmentedControl
        value={draft.mode}
        density={controlDensity}
        fullWidth={isPage}
        disabled={submitting}
        ariaLabel={t('bot.mcpAddTitle')}
        onChange={(mode) => {
          setError(undefined);
          setDraft((prev) => ({ ...prev, mode }));
        }}
        options={[
          { value: 'preset', label: t('bot.mcpAddPresetTab') },
          { value: 'custom', label: t('bot.mcpAddCustomTab') },
        ]}
      />
      {draft.mode === 'preset' ? (
        <div className={isPage ? 'relative w-full min-w-0' : 'relative min-w-0 flex-1 basis-40 max-w-full sm:max-w-64'}>
          <Search aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            size={isPage ? 'default' : 'xs'}
            density={controlDensity}
            disabled={submitting}
            value={catalogQuery}
            onChange={(event) => setCatalogQuery(event.target.value)}
            placeholder={t('bot.mcpCatalogSearchPlaceholder')}
            aria-label={t('bot.mcpCatalogSearchPlaceholder')}
            className="pl-7"
          />
        </div>
      ) : null}
    </div>
  );

  const customFormFields = (
    <>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <SettingField label={t('bot.mcpNameLabel')} htmlFor="mcp-custom-name">
          <Input
            id="mcp-custom-name"
            size={isPage ? 'default' : 'sm'}
            density={controlDensity}
            value={draft.name}
            disabled={submitting}
            placeholder={t('bot.mcpNamePlaceholder')}
            onChange={(event) => {
              setError(undefined);
              setDraft((prev) => ({ ...prev, name: event.target.value }));
            }}
            className="font-code"
          />
        </SettingField>
        <SettingField label={t('bot.mcpTransportLabel')}>
          <SegmentedControl<McpTransportKind>
            value={draft.transport}
            density={controlDensity}
            fullWidth={isPage}
            disabled={submitting}
            ariaLabel={t('bot.mcpTransportLabel')}
            onChange={(transport) => {
              setError(undefined);
              setDraft((prev) => ({ ...prev, transport }));
            }}
            options={[
              { value: 'stdio', label: t('bot.mcpTransportStdio') },
              { value: 'http', label: t('bot.mcpTransportHttp') },
            ]}
          />
        </SettingField>
      </div>

      {draft.transport === 'stdio' ? (
        <>
          <SettingField label={t('bot.mcpCommandLabel')} htmlFor="mcp-custom-command">
            <Input
              id="mcp-custom-command"
              size={isPage ? 'default' : 'sm'}
              density={controlDensity}
              value={draft.command}
              disabled={submitting}
              placeholder={t('bot.mcpCommandPlaceholder')}
              onChange={(event) => {
                setError(undefined);
                setDraft((prev) => ({ ...prev, command: event.target.value }));
              }}
              className="font-code"
            />
          </SettingField>
          <SettingField label={t('bot.mcpArgsLabel')} htmlFor="mcp-custom-args">
            <Input
              id="mcp-custom-args"
              size={isPage ? 'default' : 'sm'}
              density={controlDensity}
              value={draft.argsText}
              disabled={submitting}
              placeholder={t('bot.mcpArgsPlaceholder')}
              onChange={(event) => {
                setError(undefined);
                setDraft((prev) => ({ ...prev, argsText: event.target.value }));
              }}
              className="font-code"
            />
          </SettingField>
          <SettingField label={t('bot.mcpEnvLabel')} htmlFor="mcp-custom-env">
            <Textarea
              id="mcp-custom-env"
              size={isPage ? 'default' : 'sm'}
              rows={3}
              value={draft.envText}
              disabled={submitting}
              placeholder={t('bot.mcpEnvPlaceholder')}
              onChange={(event) => {
                setError(undefined);
                setDraft((prev) => ({ ...prev, envText: event.target.value }));
              }}
              className="font-code text-aux"
            />
          </SettingField>
        </>
      ) : (
        <>
          <SettingField label={t('bot.mcpUrlLabel')} htmlFor="mcp-custom-url">
            <Input
              id="mcp-custom-url"
              size={isPage ? 'default' : 'sm'}
              density={controlDensity}
              value={draft.url}
              disabled={submitting}
              placeholder={t('bot.mcpUrlPlaceholder')}
              onChange={(event) => {
                setError(undefined);
                setDraft((prev) => ({ ...prev, url: event.target.value }));
              }}
              className="font-code"
            />
          </SettingField>
          <SettingField label={t('bot.mcpBearerLabel')} htmlFor="mcp-custom-bearer">
            <Input
              id="mcp-custom-bearer"
              type="password"
              size={isPage ? 'default' : 'sm'}
              density={controlDensity}
              value={draft.bearerToken}
              disabled={submitting}
              placeholder={t('bot.mcpBearerPlaceholder')}
              onChange={(event) => {
                setError(undefined);
                setDraft((prev) => ({ ...prev, bearerToken: event.target.value }));
              }}
              className="font-code"
            />
          </SettingField>
        </>
      )}
    </>
  );

  const formBody = (
    <div className="flex flex-col gap-4">
      {error ? (
        <Surface
          level={isPage ? 'card' : 'raised'}
          padding="none"
          bordered={isPage}
          specular={isPage}
          role="alert"
          className="px-3 py-2"
        >
          <p className="text-caption text-destructive">{error}</p>
        </Surface>
      ) : null}

      {draft.mode === 'preset' ? (
        <div className="flex flex-col gap-3">
          {selectedPreset ? (
            <Surface
              level={isPage ? 'card' : 'raised'}
              padding="normal"
              bordered={isPage}
              specular={isPage}
              className={cn('flex shrink-0 flex-col gap-3', !isPage && 'rounded-panel')}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-body font-medium text-foreground">{selectedPreset.name}</span>
                <Badge variant="secondary" className="shrink-0 whitespace-nowrap font-code text-micro">{selectedPreset.transport}</Badge>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <SettingField label={t('bot.mcpNameLabel')} htmlFor="mcp-preset-alias">
                  <Input
                    id="mcp-preset-alias"
                    size={isPage ? 'default' : 'sm'}
                    density={controlDensity}
                    value={draft.name}
                    disabled={submitting}
                    placeholder={t('bot.mcpNamePlaceholder')}
                    onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
                    className="font-code"
                  />
                </SettingField>
                <SettingField label={t('bot.mcpBearerLabel')} htmlFor="mcp-preset-token">
                  <Input
                    id="mcp-preset-token"
                    type="password"
                    size={isPage ? 'default' : 'sm'}
                    density={controlDensity}
                    value={draft.bearerToken}
                    disabled={submitting}
                    placeholder={t('bot.mcpBearerPlaceholder')}
                    onChange={(event) => setDraft((prev) => ({ ...prev, bearerToken: event.target.value }))}
                    className="font-code"
                  />
                </SettingField>
              </div>
            </Surface>
          ) : null}

          {catalog.loading ? (
            isPage ? (
              <Surface level="card" padding="normal" bordered>
                <p className="py-6 text-center text-caption text-muted-foreground">{t('bot.mcpCatalogLoading')}</p>
              </Surface>
            ) : (
              <p className="py-6 text-center text-caption text-muted-foreground">{t('bot.mcpCatalogLoading')}</p>
            )
          ) : catalog.error ? (
            <Surface
              level={isPage ? 'card' : 'raised'}
              padding="none"
              bordered={isPage}
              specular={isPage}
              className="flex items-center justify-between gap-3 px-4 py-3"
            >
              <span className="text-caption text-destructive">{catalog.error}</span>
              <Button type="button" variant="outline" size={isPage ? 'sm' : 'xs'} density={controlDensity} onClick={() => void fetchCatalog()}>
                <RefreshCw aria-hidden="true" className="size-3" />
                {t('bot.retry')}
              </Button>
            </Surface>
          ) : filteredCatalog.length === 0 ? (
            isPage ? (
              <Surface level="card" padding="normal" bordered>
                <EmptyState size="compact" title={t('bot.mcpCatalogEmpty')} />
              </Surface>
            ) : (
              <EmptyState size="compact" title={t('bot.mcpCatalogEmpty')} />
            )
          ) : (
            <Surface
              level={isPage ? 'card' : 'raised'}
              padding="none"
              bordered={isPage}
              specular={isPage}
              className={cn('flex shrink-0 flex-col overflow-hidden', !isPage && 'rounded-panel')}
            >
              {filteredCatalog.map((item) => {
                const installed = item.installed || installedNames.has(item.name);
                const picked = draft.preset === item.name;
                return (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-4 border-b border-border-subtle px-4 py-3 last:border-b-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-code text-body font-medium text-foreground">{item.name}</span>
                        <Badge variant="secondary" className="font-code text-micro">{item.transport}</Badge>
                      </div>
                      {item.description ? (
                        <p className="mt-1 text-caption text-muted-foreground">{item.description}</p>
                      ) : null}
                      {item.requires.length > 0 ? (
                        <p className="mt-1 font-code text-micro text-muted-foreground">
                          {t('bot.mcpPresetRequires', { vars: item.requires.join(', ') })}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      size={isPage ? 'sm' : 'xs'}
                      density={controlDensity}
                      variant={installed ? 'ghost' : picked ? 'default' : 'outline'}
                      disabled={installed || submitting}
                      onClick={() => selectPreset(item)}
                    >
                      {installed ? (
                        <>
                          <Check aria-hidden="true" className="size-3" />
                          {t('bot.mcpPresetInstalled')}
                        </>
                      ) : (
                        <>
                          <Plus aria-hidden="true" className="size-3" />
                          {t('bot.mcpPresetInstall')}
                        </>
                      )}
                    </Button>
                  </div>
                );
              })}
            </Surface>
          )}
        </div>
      ) : isPage ? (
        <Surface level="card" padding="normal" bordered className="flex flex-col gap-4">
          {customFormFields}
        </Surface>
      ) : (
        <div className="flex flex-col gap-4">{customFormFields}</div>
      )}
    </div>
  );

  if (isPage) {
    return (
      <div
        className="hf-nav-push flex flex-col gap-4 pb-6"
        data-mcp-add-dialog="true"
        data-mcp-add-scroll="true"
        data-presentation="page"
      >
        <p className="text-caption text-muted-foreground">{t('bot.mcpAddDesc', { bot: targetLabel })}</p>
        {subHeaderContent}
        {formBody}
        <div className="flex flex-col-reverse gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            density={controlDensity}
            disabled={submitting}
            onClick={onClose}
            className="w-full"
          >
            {t('settings.cancel')}
          </Button>
          {draft.mode === 'custom' || selectedPreset ? (
            <Button
              type="button"
              density={controlDensity}
              disabled={submitting || !onAddServer}
              onClick={() => {
                void submitDraft(draft);
              }}
              className="w-full"
            >
              {submitting ? t('bot.mcpAdding') : t('bot.mcpAddSubmit')}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
      onClose={onClose}
      closeDisabled={submitting}
      portal={false}
      size="2xl"
      maxHeight="md"
      contentDataAttrs={{ 'data-mcp-add-dialog': 'true' }}
      bodyDataAttrs={{ 'data-mcp-add-scroll': 'true' }}
      title={t('bot.mcpAddTitle')}
      description={t('bot.mcpAddDesc', { bot: targetLabel })}
      subHeader={subHeaderContent}
      footer={
        <>
          <Button type="button" variant="ghost" size="sm" disabled={submitting} onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          {draft.mode === 'custom' || selectedPreset ? (
            <Button
              type="button"
              size="sm"
              disabled={submitting || !onAddServer}
              onClick={() => {
                void submitDraft(draft);
              }}
            >
              {submitting ? t('bot.mcpAdding') : t('bot.mcpAddSubmit')}
            </Button>
          ) : null}
        </>
      }
    >
      {formBody}
    </ModalShell>
  );
}
