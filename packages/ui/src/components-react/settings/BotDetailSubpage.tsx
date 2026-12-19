import * as React from 'react';
import { ArrowLeft, Copy } from 'lucide-react';
import type {
  ConstellationNode,
  LearningDetailState,
  LearningLoadState,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Surface } from '../primitives/Surface.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SkillMarkdownView, type SkillMarkdownViewMode } from '../patterns/SkillMarkdownView.js';
import type { SettingsActions } from './settingsModel.js';

export type BotSubpageTarget =
  | { type: 'skill'; name: string; description?: string; enabled?: boolean }
  | { type: 'memory'; nodeId: string; profile: string };

export interface BotDetailSubpageProps {
  target: BotSubpageTarget;
  targetProfile: string;
  learningState: LearningLoadState;
  learningDetail: LearningDetailState;
  onBack: () => void;
  onInspectSkill?: SettingsActions['onInspectSkill'];
  onSelectMemoryNode: (nodeId: string, profile: string) => void;
  onCopy?: SettingsActions['onCopy'];
  onNotify?: SettingsActions['onNotify'];
}

export function BotDetailSubpage({
  target,
  targetProfile,
  learningState,
  learningDetail,
  onBack,
  onInspectSkill,
  onSelectMemoryNode,
  onCopy,
  onNotify,
}: BotDetailSubpageProps): React.ReactElement {
  const [skillViewMode, setSkillViewMode] = React.useState<SkillMarkdownViewMode>('rendered');
  const [skillRetryNonce, setSkillRetryNonce] = React.useState(0);
  const [skillState, setSkillState] = React.useState<{
    loading: boolean;
    content: string;
    source?: string;
    error?: string;
  }>({ loading: false, content: '' });

  const graph = learningState.status === 'ready' ? learningState.graph : undefined;
  const memoryNodeId = target.type === 'memory' ? target.nodeId : '';
  const node: ConstellationNode | undefined =
    target.type === 'memory' ? graph?.nodes.find((n) => n.id === memoryNodeId) : undefined;
  const relatedNodes: ConstellationNode[] = React.useMemo(() => {
    if (!graph || !node) return [];
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const relatedIds = new Set<string>();
    for (const edge of graph.edges) {
      if (edge.source === node.id && edge.target !== node.id) relatedIds.add(edge.target);
      else if (edge.target === node.id && edge.source !== node.id) relatedIds.add(edge.source);
    }
    return Array.from(relatedIds)
      .map((id) => byId.get(id))
      .filter((n): n is ConstellationNode => Boolean(n));
  }, [graph, node]);

  React.useEffect(() => {
    if (target.type !== 'skill') return;
    let cancelled = false;
    setSkillViewMode('rendered');
    if (!onInspectSkill) {
      setSkillState({ loading: false, content: target.description ?? '' });
      return;
    }
    setSkillState({ loading: true, content: '' });
    void onInspectSkill(targetProfile, target.name, target.description)
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.data) {
          setSkillState({
            loading: false,
            content: res.data.markdown,
            source: res.data.source,
          });
        } else {
          setSkillState({
            loading: false,
            content: '',
            error: res.message || t('settings.loadFailed'),
          });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSkillState({
          loading: false,
          content: '',
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [target, targetProfile, onInspectSkill, skillRetryNonce]);

  const handleCopySkill = async (): Promise<void> => {
    if (!skillState.content || !onCopy) return;
    const ok = await onCopy(skillState.content);
    if (ok) onNotify?.(t('bot.copied'));
  };

  if (target.type === 'skill') {
    return (
      <div data-bot-subpage="skill" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-6">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-bot-subpage-back="true"
            onClick={onBack}
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            <span>{t('bot.subpageBackSkills')}</span>
          </Button>
          <div className="flex items-center gap-2">
            <SegmentedControl
              ariaLabel={t('bot.skillViewModeAria')}
              value={skillViewMode}
              onChange={(next) => setSkillViewMode(next as SkillMarkdownViewMode)}
              options={[
                { value: 'rendered', label: t('bot.skillViewRendered') },
                { value: 'raw', label: t('bot.skillViewRaw') },
              ]}
            />
            {skillState.content ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  void handleCopySkill();
                }}
              >
                <Copy aria-hidden="true" className="size-3" />
                <span>{t('bot.skillCopyMarkdown')}</span>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 py-6 pb-16">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-4">
              <div className="flex items-center gap-2">
                <h2 className="font-code text-title font-semibold text-foreground">{target.name}</h2>
                {skillState.source ? (
                  <span className="rounded-inner border border-border-subtle bg-panel px-2 text-caption text-muted-foreground">
                    {skillState.source}
                  </span>
                ) : null}
              </div>
            </div>

            {skillState.loading ? (
              <Skeleton className="h-48 w-full rounded-card" />
            ) : skillState.error ? (
              <EmptyState
                title={skillState.error}
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setSkillRetryNonce((n) => n + 1)}
                  >
                    {t('bot.retry')}
                  </Button>
                }
              />
            ) : !skillState.content ? (
              <EmptyState title={target.description || t('bot.skillInspectEmpty')} />
            ) : (
              <SkillMarkdownView
                markdown={skillState.content}
                viewMode={skillViewMode}
                surface="card"
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  const detailText =
    learningDetail.status === 'ready' && learningDetail.id === target.nodeId
      ? learningDetail.content
      : undefined;

  return (
    <div data-bot-subpage="memory" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-6">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-bot-subpage-back="true"
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          <span>{t('bot.subpageBackMemory')}</span>
        </Button>
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 py-6 pb-16">
        {!node ? (
          <EmptyState title={t('bot.memoryNoContent')} />
        ) : (
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 rounded-inner border border-border-subtle bg-panel px-2 text-caption font-medium text-foreground">
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full ${
                    node.kind === 'skill' ? 'bg-success' : 'bg-info'
                  }`}
                />
                {node.kind === 'skill'
                  ? t('bot.memoryNodeKindSkill')
                  : t('bot.memoryNodeKindMemory')}
              </span>
              <span className="font-code text-caption text-muted-foreground tabular-nums">
                {t('bot.memoryRefsCount', { count: node.uses })}
              </span>
            </div>

            <h2 className="text-title font-semibold tracking-tight text-foreground">{node.label}</h2>

            {learningDetail.status === 'loading' ? (
              <Skeleton className="h-32 w-full rounded-card" />
            ) : learningDetail.status === 'error' ? (
              <EmptyState
                title={learningDetail.message || t('mobile.memory.loadError')}
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onSelectMemoryNode(node.id, target.profile)}
                  >
                    {t('bot.retry')}
                  </Button>
                }
              />
            ) : (
              <Surface level="card" bordered padding="normal">
                <p className="whitespace-pre-wrap text-body text-foreground">
                  {detailText || t('bot.memoryNoContent')}
                </p>
              </Surface>
            )}

            <div className="flex flex-col gap-2 border-t border-border-subtle pt-4">
              <span className="text-caption font-medium text-muted-foreground">
                {t('bot.memoryRelatedNodes')}
              </span>
              {relatedNodes.length === 0 ? (
                <span className="text-caption text-muted-foreground">
                  {t('bot.memoryNoRelatedNodes')}
                </span>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {relatedNodes.map((rel) => (
                    <Button
                      key={rel.id}
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => onSelectMemoryNode(rel.id, target.profile)}
                    >
                      {rel.label}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
