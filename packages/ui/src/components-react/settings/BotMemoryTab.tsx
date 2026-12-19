import * as React from 'react';
import { RotateCw, Search } from 'lucide-react';
import {
  layoutFullConstellationGraph,
  normalizeLearningProfile,
  type LearningFilterKind,
  type LearningLoadState,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { CognitiveStarMapCanvas } from '../learning/CognitiveStarMapCanvas.js';

export type MemoryViewMode = 'star' | 'list';

export interface BotMemoryTabProps {
  targetProfile: string;
  learningState: LearningLoadState;
  onEnsureLoaded?: (profile: string) => void;
  onRefresh: (profile: string) => void;
  onOpenNodeDetail: (nodeId: string, profile: string) => void;
}

export function BotMemoryTab({
  targetProfile,
  learningState,
  onEnsureLoaded,
  onRefresh,
  onOpenNodeDetail,
}: BotMemoryTabProps): React.ReactElement {
  const normalizedProfile = normalizeLearningProfile(targetProfile);
  const [viewMode, setViewMode] = React.useState<MemoryViewMode>('star');
  const [filter, setFilter] = React.useState<LearningFilterKind>('all');
  const [query, setQuery] = React.useState('');
  const [selectedId, setSelectedId] = React.useState<string | undefined>(undefined);

  const loadedProfile =
    learningState.status !== 'idle' && learningState.profile
      ? normalizeLearningProfile(learningState.profile)
      : undefined;
  const isProfileMismatch = Boolean(loadedProfile && loadedProfile !== normalizedProfile);

  React.useEffect(() => {
    setSelectedId(undefined);
    setFilter('all');
    setQuery('');
  }, [normalizedProfile]);

  React.useEffect(() => {
    if (learningState.status === 'idle' || isProfileMismatch) {
      onEnsureLoaded?.(normalizedProfile);
    }
  }, [normalizedProfile, learningState.status, isProfileMismatch, onEnsureLoaded]);

  const effectiveState: LearningLoadState = isProfileMismatch
    ? { status: 'loading', profile: normalizedProfile }
    : learningState;

  const layout = React.useMemo(() => {
    if (effectiveState.status !== 'ready') return null;
    return layoutFullConstellationGraph(effectiveState.graph, {
      selectedId,
      filter,
    });
  }, [effectiveState, selectedId, filter]);

  const listNodes = React.useMemo(() => {
    if (effectiveState.status !== 'ready') return [];
    const q = query.trim().toLowerCase();
    return effectiveState.graph.nodes.filter((node) => {
      if (filter !== 'all' && node.kind !== filter) return false;
      if (!q) return true;
      return (
        node.label.toLowerCase().includes(q) ||
        node.id.toLowerCase().includes(q)
      );
    });
  }, [effectiveState, filter, query]);

  if (effectiveState.status === 'idle' || effectiveState.status === 'loading') {
    return (
      <div
        data-testid="desktop-constellation-loading"
        className="flex flex-1 flex-col gap-4 px-6 py-5"
        aria-busy="true"
      >
        <Skeleton className="h-9 w-full rounded-card" />
        <Skeleton className="h-64 w-full rounded-card" />
      </div>
    );
  }

  if (effectiveState.status === 'error') {
    return (
      <EmptyState
        title={effectiveState.message || t('mobile.memory.loadError')}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => onRefresh(normalizedProfile)}>
            {t('bot.retry')}
          </Button>
        }
      />
    );
  }

  const graph = effectiveState.graph;
  if (graph.nodes.length === 0) {
    return (
      <EmptyState
        title={t('mobile.inspector.emptyMemory')}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => onRefresh(normalizedProfile)}>
            {t('mobile.memory.refreshAria')}
          </Button>
        }
      />
    );
  }

  return (
    <div data-bot-memory-panel="true" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-6 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-card border border-border-subtle bg-panel p-1">
            <Button
              type="button"
              size="xs"
              variant={viewMode === 'star' ? 'secondary' : 'ghost'}
              data-memory-view="star"
              aria-pressed={viewMode === 'star'}
              onClick={() => setViewMode('star')}
            >
              {t('bot.memoryViewStar')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant={viewMode === 'list' ? 'secondary' : 'ghost'}
              data-memory-view="list"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
            >
              {t('bot.memoryViewList')}
            </Button>
          </div>

          <SegmentedControl
            ariaLabel={t('bot.tabConstellation')}
            value={filter}
            onChange={(next) => setFilter(next as LearningFilterKind)}
            options={[
              { value: 'all', label: t('mobile.memory.filterAll') },
              { value: 'memory', label: t('mobile.memory.filterMemory') },
              { value: 'skill', label: t('mobile.memory.filterSkill') },
            ]}
          />

          {viewMode === 'list' ? (
            <div className="relative w-48">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 size-3 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                size="sm"
                value={query}
                data-memory-search="true"
                aria-label={t('bot.memorySearchPlaceholder')}
                placeholder={t('bot.memorySearchPlaceholder')}
                onChange={(event) => setQuery(event.target.value)}
                className="pl-8"
              />
            </div>
          ) : null}
        </div>

        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={t('mobile.memory.refreshAria')}
          onClick={() => onRefresh(normalizedProfile)}
        >
          <RotateCw aria-hidden="true" className="size-3" />
        </Button>
      </div>

      {viewMode === 'star' && layout ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden px-6 py-4">
          <CognitiveStarMapCanvas
            layout={layout}
            variant="desktop"
            testIdPrefix="desktop-constellation"
            selectedId={selectedId}
            fitTriggerKey={`${normalizedProfile}:${filter}:${graph.nodes.length}:${graph.edges.length}`}
            onSelectNode={(nodeId) => {
              setSelectedId(nodeId);
              onOpenNodeDetail(nodeId, normalizedProfile);
            }}
            onOpenNodeDetail={(nodeId) => onOpenNodeDetail(nodeId, normalizedProfile)}
          />
        </div>
      ) : (
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 py-2 pb-16">
          {listNodes.length === 0 ? (
            <EmptyState
              size="compact"
              title={t('bot.memoryEmptyList')}
              actions={
                query ? (
                  <Button type="button" variant="outline" size="xs" onClick={() => setQuery('')}>
                    {t('bot.galleryResetSearch')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="divide-y divide-border-subtle">
              {listNodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  data-memory-list-row={node.id}
                  onClick={() => onOpenNodeDetail(node.id, normalizedProfile)}
                  className="group flex w-full items-center justify-between gap-4 px-3 py-3 text-left transition-colors hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      aria-hidden="true"
                      className={`size-2 shrink-0 rounded-full ${
                        node.kind === 'skill' ? 'bg-success' : 'bg-info'
                      }`}
                    />
                    <span className="truncate text-body font-medium text-foreground">
                      {node.label}
                    </span>
                    <span className="shrink-0 rounded-inner border border-border-subtle bg-panel px-2 text-micro text-muted-foreground">
                      {node.kind === 'skill'
                        ? t('bot.memoryNodeKindSkill')
                        : t('bot.memoryNodeKindMemory')}
                    </span>
                  </div>
                  <span className="shrink-0 font-code text-caption text-muted-foreground tabular-nums">
                    {t('bot.memoryRefsCount', { count: node.uses })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
