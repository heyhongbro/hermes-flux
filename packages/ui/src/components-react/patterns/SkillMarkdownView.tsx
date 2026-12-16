/**
 * 技能与节点 Markdown 正文及 YAML Frontmatter 共享视图组件 (SkillMarkdownView)
 */

import * as React from 'react';
import { splitSkillMarkdownFrontmatter } from '@hermes-flux/core';
import { MarkdownBlock } from '../conversation/MarkdownBlock.js';

export type SkillMarkdownViewMode = 'rendered' | 'raw';

export interface SkillMarkdownViewProps {
  markdown: string;
  viewMode: SkillMarkdownViewMode;
  fallbackToRawPreWhenNoFrontmatter?: boolean;
}

export function SkillMarkdownView({
  markdown,
  viewMode,
  fallbackToRawPreWhenNoFrontmatter = false,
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
        <div className="flex shrink-0 flex-col gap-1 rounded-panel surface-raised px-3 py-2">
          {parsed.frontmatter.map((entry) => (
            <div key={entry.key} className="flex items-baseline gap-3 text-caption">
              <span className="shrink-0 font-code text-muted-foreground">{entry.key}</span>
              <span className="min-w-0 flex-1 break-words text-foreground">{entry.value}</span>
            </div>
          ))}
        </div>
      ) : null}
      {parsed.body.trim() ? (
        <MarkdownBlock content={parsed.body} className="text-body" />
      ) : fallbackToRawPreWhenNoFrontmatter && parsed.frontmatter.length === 0 ? (
        <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words rounded-panel bg-code p-4 font-code text-aux leading-normal text-foreground">
          {markdown}
        </pre>
      ) : null}
    </div>
  );
}
