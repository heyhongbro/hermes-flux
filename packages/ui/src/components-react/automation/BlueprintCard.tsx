import * as React from 'react';
import {
  Activity,
  BookOpen,
  CalendarClock,
  Clock,
  Code2,
  Newspaper,
  Sparkles,
} from 'lucide-react';
import type { BlueprintCategory, BlueprintItem } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { formatScheduleHuman, resolveBlueprintSlotText, resolveBlueprintText } from './scheduleLabels.js';

export interface BlueprintCardProps {
  readonly blueprint: BlueprintItem;
  readonly density?: 'desktop' | 'mobile';
  readonly onLaunch: (blueprint: BlueprintItem) => void;
}

const CATEGORY_ICON: Record<BlueprintCategory, React.ComponentType<{ size?: number; className?: string }>> = {
  briefing: Newspaper,
  engineering: Code2,
  monitoring: Activity,
  knowledge: BookOpen,
  custom: Sparkles,
};

/**
 * 自动化蓝图单条行组件（Linear hairline 行式设计，无卡片套卡片重边框）。
 */
export function BlueprintCard({
  blueprint,
  density = 'desktop',
  onLaunch,
}: BlueprintCardProps): React.ReactElement {
  const isMobile = density === 'mobile';
  const Icon = CATEGORY_ICON[blueprint.category] ?? CalendarClock;
  const text = resolveBlueprintText(blueprint);
  const humanSchedule = formatScheduleHuman(blueprint.defaultSchedule);

  return (
    <div
      data-testid={isMobile ? `mobile-bp-card-${blueprint.slug}` : `blueprint-card-${blueprint.slug}`}
      className={cn(
        'box-border flex flex-col justify-between gap-2 border-b border-border-subtle transition-colors hover:bg-card-hover',
        isMobile ? 'px-4 py-3' : 'px-3 py-3',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-card border border-border-subtle bg-panel text-secondary-foreground">
            <Icon size={14} aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className={cn('truncate font-semibold text-foreground', isMobile ? 'text-section' : 'text-body')}>
              {text.title}
            </span>
            <span className="truncate font-code text-micro text-muted-foreground">
              /{blueprint.slug}
            </span>
          </div>
        </div>

        <Badge
          variant={blueprint.origin === 'gateway' ? 'default' : 'secondary'}
          className="shrink-0 text-micro"
        >
          {blueprint.origin === 'gateway' ? t('automation.originGateway') : t('automation.originBuiltin')}
        </Badge>
      </div>

      <p className="m-0 line-clamp-2 text-aux text-muted-foreground">{text.description}</p>

      {blueprint.slots.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {blueprint.slots.slice(0, 3).map((slot) => {
            const slotText = resolveBlueprintSlotText(slot);
            return (
              <span
                key={slot.key}
                className="rounded-inner border border-border-subtle bg-secondary px-2 py-0 text-micro text-muted-foreground"
              >
                {slotText.label}
              </span>
            );
          })}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="inline-flex min-w-0 items-center gap-1 truncate font-code text-caption text-muted-foreground">
          <Clock size={11} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{humanSchedule}</span>
        </span>
        <Button
          type="button"
          size={isMobile ? 'sm' : 'xs'}
          density={density}
          variant="secondary"
          data-testid={isMobile ? `mobile-bp-launch-${blueprint.slug}` : `blueprint-launch-btn-${blueprint.slug}`}
          onClick={() => onLaunch(blueprint)}
        >
          {t('automation.useBlueprintBtn')}
        </Button>
      </div>
    </div>
  );
}
