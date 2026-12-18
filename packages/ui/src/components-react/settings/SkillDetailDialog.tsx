import * as React from 'react';
import { BookOpen, Copy, RotateCcw } from 'lucide-react';
import type { SkillInspectView } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Surface } from '../primitives/Surface.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SkillMarkdownView, type SkillMarkdownViewMode } from '../patterns/SkillMarkdownView.js';
import type { SettingsActions } from './settingsModel.js';

/**
 * 技能完整说明与源码查看弹窗（格式化后优雅预览 / 格式化前原始源码切换）。
 *
 * 【设计意图 (Why)】
 *   Skill 文件本身是以 Markdown（含可选 YAML frontmatter）编写的能力规范。
 *   列表行只承载名称与一行简介，点击条目时在二级模态窗口中按双视图呈现：
 *   1. 「优雅预览」剥离顶层 frontmatter 元数据单独排版，正文复用全站唯一的
 *      `MarkdownBlock`（自带代码高亮与一键复制）；
 *   2. 「原始源码」保留未经解析的 `SKILL.md` 原文（含 frontmatter），方便审校与复制。
 *
 * 【约束与规则 (Rules)】
 *   1. 使用 `Dialog` 原语 + `portal={false}` + `max-h-modal-md` + `shrink-0` 滚动保护；
 *   2. 异步 inspect 内建自增序列令牌与 `try/catch/finally`，切技能或重试绝不串台或卡死；
 *   3. 所有文案走 `t()`，严禁硬编码实体称谓与原生调色板类名。
 */

export type { SkillMarkdownViewMode };

export interface SkillDetailDialogProps {
  skillName: string | null;
  presentation?: 'dialog' | 'page';
  targetProfile: string;
  fallbackDescription?: string;
  uses?: number;
  date?: string;
  relatedSkills?: ReadonlyArray<{ id: string; label: string; uses: number }>;
  onSelectRelatedSkill?: (id: string) => void;
  onClose: () => void;
  onInspectSkill?: SettingsActions['onInspectSkill'];
  onCopy?: SettingsActions['onCopy'];
  onNotify?: SettingsActions['onNotify'];
}

export function SkillDetailDialog({
  skillName,
  presentation = 'dialog',
  targetProfile,
  fallbackDescription,
  uses,
  date,
  relatedSkills,
  onSelectRelatedSkill,
  onClose,
  onInspectSkill,
  onCopy,
  onNotify,
}: SkillDetailDialogProps): React.ReactElement | null {
  const isPage = presentation === 'page';
  const controlDensity = isPage ? 'mobile' : 'desktop';
  const [viewMode, setViewMode] = React.useState<SkillMarkdownViewMode>('rendered');
  const [state, setState] = React.useState<{
    loading: boolean;
    data?: SkillInspectView;
    error?: string;
  }>({ loading: false });
  const seqRef = React.useRef(0);

  const loadSkill = React.useCallback(async () => {
    if (!skillName || !onInspectSkill) return;
    const seq = ++seqRef.current;
    setState({ loading: true });
    try {
      const result = await onInspectSkill(targetProfile, skillName, fallbackDescription);
      if (seq !== seqRef.current) return;
      if (!result.ok || !result.data) {
        setState({ loading: false, error: result.message || t('settings.loadFailed') });
        return;
      }
      setState({ loading: false, data: result.data });
    } catch (error) {
      if (seq !== seqRef.current) return;
      setState({
        loading: false,
        error: error instanceof Error && error.message ? error.message : t('settings.loadFailed'),
      });
    }
  }, [skillName, targetProfile, fallbackDescription, onInspectSkill]);

  React.useEffect(() => {
    if (!skillName) {
      seqRef.current += 1;
      setState({ loading: false });
      return;
    }
    setViewMode('rendered');
    void loadSkill();
  }, [skillName, loadSkill]);

  const data = state.data;
  const markdown = data?.markdown ?? '';

  if (!skillName) return null;

  const description = data?.description || fallbackDescription || '';

  const handleCopyMarkdown = async (): Promise<void> => {
    if (!markdown || !onCopy) return;
    const ok = await onCopy(markdown);
    if (ok) onNotify?.(t('bot.copied'));
  };

  const leadingIcon = (
    <span
      aria-hidden="true"
      className={cn(
        'mt-1 flex size-8 shrink-0 items-center justify-center rounded-card text-muted-foreground',
        isPage ? 'border border-border-subtle bg-input' : 'surface-raised',
      )}
    >
      <BookOpen aria-hidden="true" className="size-4" />
    </span>
  );

  const titleMeta = (
    <>
      {typeof uses === 'number' ? (
        <Badge variant="secondary">{t('mobile.memory.usesCount', { count: uses })}</Badge>
      ) : null}
      {date ? <Badge variant="secondary">{date}</Badge> : null}
      {data?.source ? (
        <Badge variant="secondary">{`${t('bot.skillMetaSource')}: ${data.source}`}</Badge>
      ) : null}
      {data?.category ? <Badge variant="secondary">{data.category}</Badge> : null}
      {data?.isPreview ? <Badge variant="secondary">{t('bot.skillInspectPreviewBadge')}</Badge> : null}
      {data?.tags?.map((tag) => (
        <Badge key={tag} variant="secondary">
          {tag}
        </Badge>
      ))}
    </>
  );

  const headerExtra =
    relatedSkills && relatedSkills.length > 0 && onSelectRelatedSkill ? (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-caption text-muted-foreground">{t('mobile.memory.relatedSkillsTitle')}</span>
        {relatedSkills.map((rel) => (
          <Button
            key={rel.id}
            type="button"
            variant="outline"
            size={isPage ? 'sm' : 'xs'}
            density={controlDensity}
            onClick={() => onSelectRelatedSkill(rel.id)}
          >
            <span>{rel.label}</span>
            {rel.uses > 0 ? <span className="font-code text-muted-foreground">{`x${rel.uses}`}</span> : null}
          </Button>
        ))}
      </div>
    ) : undefined;

  const subHeader = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <SegmentedControl
        value={viewMode}
        density={controlDensity}
        options={[
          { value: 'rendered', label: t('bot.skillViewRendered') },
          { value: 'raw', label: t('bot.skillViewRaw') },
        ]}
        ariaLabel={t('bot.skillViewModeAria')}
        onChange={setViewMode}
      />
      {onCopy ? (
        <Button
          type="button"
          variant="outline"
          size={isPage ? 'sm' : 'xs'}
          density={controlDensity}
          disabled={!markdown || state.loading}
          onClick={() => {
            void handleCopyMarkdown();
          }}
          className="shrink-0"
        >
          <Copy aria-hidden="true" className="size-3" />
          <span>{t('bot.skillCopyMarkdown')}</span>
        </Button>
      ) : null}
    </div>
  );

  const detailBody = state.loading ? (
    <div className="flex flex-col gap-3" role="status" aria-label={t('bot.skillInspectLoading')}>
      <Skeleton className="h-5 w-48" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-24 w-full" />
      <p className="text-caption text-muted-foreground">{t('bot.skillInspectLoading')}</p>
    </div>
  ) : state.error ? (
    <Surface
      level={isPage ? 'card' : 'raised'}
      padding="none"
      bordered={isPage}
      specular={isPage}
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
    >
      <span className="text-caption text-destructive">{state.error}</span>
      <Button
        type="button"
        variant="outline"
        size={isPage ? 'sm' : 'xs'}
        density={controlDensity}
        onClick={() => {
          void loadSkill();
        }}
        className="shrink-0"
      >
        <RotateCcw aria-hidden="true" className="size-3" />
        <span>{t('bot.retry')}</span>
      </Button>
    </Surface>
  ) : !markdown ? (
    <Surface level={isPage ? 'card' : 'raised'} padding="normal" bordered={isPage} specular={isPage}>
      <EmptyState size="compact" title={t('bot.skillInspectEmpty')} />
    </Surface>
  ) : (
    <SkillMarkdownView
      markdown={markdown}
      viewMode={viewMode}
      surface={isPage ? 'card' : 'raised'}
    />
  );

  if (isPage) {
    return (
      <div
        className="hf-nav-push flex flex-col gap-4 pb-6"
        data-skill-detail-dialog="true"
        data-skill-detail-scroll="true"
        data-presentation="page"
      >
        <Surface level="card" padding="normal" bordered className="flex items-start gap-3">
          {leadingIcon}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-title font-semibold text-foreground">{data?.name || skillName}</h2>
              {titleMeta}
            </div>
            <p className="mt-1 text-caption text-muted-foreground">{description || skillName}</p>
          </div>
        </Surface>
        {headerExtra}
        {subHeader}
        {detailBody}
      </div>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onClose={onClose}
      portal={false}
      size="sheet-xl"
      maxHeight="xl"
      contentDataAttrs={{ 'data-skill-detail-dialog': 'true' }}
      bodyDataAttrs={{ 'data-skill-detail-scroll': 'true' }}
      leading={leadingIcon}
      title={data?.name || skillName}
      titleMeta={titleMeta}
      description={description || skillName}
      headerExtra={headerExtra}
      subHeader={subHeader}
    >
      {detailBody}
    </ModalShell>
  );
}
