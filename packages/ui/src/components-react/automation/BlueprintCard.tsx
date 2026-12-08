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
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Surface } from '../primitives/Surface.js';
import { formatScheduleHuman, resolveBlueprintSlotText, resolveBlueprintText } from './scheduleLabels.js';

export interface BlueprintCardProps {
  readonly blueprint: BlueprintItem;
  readonly onLaunch: (blueprint: BlueprintItem) => void;
}

const CATEGORY_ICON: Record<BlueprintCategory, React.ComponentType<{ size?: number; className?: string }>> = {
  briefing: Newspaper,
  engineering: Code2,
  monitoring: Activity,
  knowledge: BookOpen,
  custom: Sparkles,
};

export function BlueprintCard({ blueprint, onLaunch }: BlueprintCardProps): React.ReactElement {
  const Icon = CATEGORY_ICON[blueprint.category] ?? CalendarClock;
  const text = resolveBlueprintText(blueprint);
  const humanSchedule = formatScheduleHuman(blueprint.defaultSchedule);

  return (
    <Surface
      level="card"
      padding="loose"
      bordered
      specular
      data-testid={`blueprint-card-${blueprint.slug}`}
      className="flex flex-col justify-between gap-3 transition-colors hover:bg-card-hover"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-card border border-primary-border bg-primary-subtle text-foreground">
              <Icon size={16} aria-hidden="true" />
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-section font-semibold text-foreground">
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

        <p className="flux-auto-clamp-2 m-0 text-aux text-secondary-foreground">
          {text.description}
        </p>

        {blueprint.slots.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            {blueprint.slots.slice(0, 3).map((slot) => {
              const slotText = resolveBlueprintSlotText(slot);
              return (
                <span
                  key={slot.key}
                  className="rounded-inner border border-border-subtle bg-secondary px-2 py-1 text-micro text-muted-foreground"
                >
                  {slotText.label}
                </span>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-3">
        <span className="inline-flex min-w-0 items-center gap-1 truncate font-code text-caption text-muted-foreground">
          <Clock size={11} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{humanSchedule}</span>
        </span>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          data-testid={`blueprint-launch-btn-${blueprint.slug}`}
          onClick={() => onLaunch(blueprint)}
        >
          {t('automation.useBlueprintBtn')}
        </Button>
      </div>
    </Surface>
  );
}
