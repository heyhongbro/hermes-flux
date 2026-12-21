/**
 * 技能与节点 Markdown 正文及 YAML Frontmatter 共享视图组件 (SkillMarkdownView)
 */

import * as React from 'react';
import { splitSkillMarkdownFrontmatter } from '@hermes-flux/core';
import { MarkdownBlock } from '../conversation/MarkdownBlock.js';
import { Surface } from '../primitives/Surface.js';

export type SkillMarkdownViewMode = 'rendered' | 'raw';

export interface SkillMarkdownViewProps {
  markdown: string;
  viewMode: SkillMarkdownViewMode;
  fallbackToRawPreWhenNoFrontmatter?: boolean;
  surface?: 'raised' | 'card' | 'document';
}

function SkillProperty({ name, value }: { name: string; value: string }): React.ReactElement {
  const tags = name === 'tags' && value.startsWith('[') && value.endsWith(']')
    ? value.slice(1, -1).split(',').map(tag => tag.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
    : [];
  return (
    <div className="flex flex-wrap items-baseline gap-2 text-body">
      <span className="w-28 shrink-0 font-code text-caption text-muted-foreground">{name}</span>
      {tags.length ? (
        <div className="flex min-w-0 flex-1 flex-wrap gap-2">
          {tags.map((tag, index) => (
            <span key={index} className="rounded-inner border border-border bg-card px-2 py-1 text-caption font-medium">{tag}</span>
          ))}
        </div>
      ) : <span className="min-w-0 flex-1 break-words text-foreground">{value}</span>}
    </div>
  );
}

export function SkillMarkdownView({
  markdown,
  viewMode,
  fallbackToRawPreWhenNoFrontmatter = false,
  surface = 'raised',
}: SkillMarkdownViewProps): React.ReactElement {
  const parsed = React.useMemo(() => splitSkillMarkdownFrontmatter(markdown), [markdown]);

  if (viewMode === 'raw') {
    return (
      <pre
        data-skill-markdown-raw="true"
        className="m-0 overflow-x-auto whitespace-pre-wrap break-words rounded-panel bg-code p-4 font-code text-aux leading-normal text-foreground"
      >
        {markdown}
      </pre>
    );
  }

  return (
    <div data-skill-markdown-rendered="true" className="flex flex-col gap-4">
      {parsed.frontmatter.length > 0 ? (
        <Surface
          level={surface === 'document' ? 'panel' : surface}
          padding={surface === 'document' ? 'loose' : 'tight'}
          bordered={surface !== 'raised'}
          specular={surface === 'card'}
          className={surface === 'document' ? 'flex shrink-0 flex-col gap-2 rounded-window px-5' : 'flex shrink-0 flex-col gap-1 px-3'}
        >
          {surface === 'document' ? parsed.frontmatter.map(entry => (
            <SkillProperty key={entry.key} name={entry.key} value={entry.value} />
          )) : parsed.frontmatter.map((entry) => (
            <div key={entry.key} className="flex items-baseline gap-3 text-caption">
              <span className="shrink-0 font-code text-muted-foreground">{entry.key}</span>
              <span className="min-w-0 flex-1 break-words text-foreground">{entry.value}</span>
            </div>
          ))}
        </Surface>
      ) : null}
      {parsed.body.trim() ? (
        surface === 'card' ? (
          <Surface level="card" padding="loose" bordered specular>
            <MarkdownBlock content={parsed.body} className="text-body" />
          </Surface>
        ) : (
          <MarkdownBlock content={parsed.body} className={surface === 'document' ? 'skill-document' : 'text-body'} />
        )
      ) : fallbackToRawPreWhenNoFrontmatter && parsed.frontmatter.length === 0 ? (
        <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words rounded-panel bg-code p-4 font-code text-aux leading-normal text-foreground">
          {markdown}
        </pre>
      ) : null}
    </div>
  );
}
