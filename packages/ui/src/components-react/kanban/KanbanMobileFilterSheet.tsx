import * as React from 'react';
import { Server, Settings2 } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { BotSelector, type BotSelectorOption } from '../patterns/BotSelector.js';
import { type GatewaySwitcherItem } from '../patterns/GatewaySwitcher.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { OptionSwitcher } from '../patterns/OptionSwitcher.js';

export interface KanbanMobileFilterSheetProps {
  readonly open: boolean;
  readonly isMultiDevice: boolean;
  readonly hasFilters: boolean;
  readonly gateways: readonly GatewaySwitcherItem[];
  readonly gatewayFilter: string;
  readonly botFilter: string;
  readonly filterBotOptions: readonly BotSelectorOption[];
  readonly onSelectGatewayFilter: (gatewayId: string) => void;
  readonly onChangeBotFilter: (botId: string) => void;
  readonly onClearFilters: () => void;
  readonly onOpenOrchestration: () => void;
  readonly onClose: () => void;
}

export function KanbanMobileFilterSheet({
  open,
  isMultiDevice,
  hasFilters,
  gateways,
  gatewayFilter,
  botFilter,
  filterBotOptions,
  onSelectGatewayFilter,
  onChangeBotFilter,
  onClearFilters,
  onOpenOrchestration,
  onClose,
}: KanbanMobileFilterSheetProps): React.ReactElement | null {
  if (!open) return null;

  return (
    <ModalShell
      open
      onOpenChange={(next) => !next && onClose()}
      mobileSheet
      portal={false}
      showClose={false}
      size="flow"
      maxHeight="lg"
      footerStacked
      data-testid="mobile-kanban-filter-sheet"
      title={t('kanban.filtersBtn')}
      srDescription={t('kanban.filtersBtn')}
      titleMeta={
        hasFilters ? (
          <Button type="button" variant="ghost" size="xs" density="mobile" onClick={onClearFilters}>
            {t('kanban.reset')}
          </Button>
        ) : undefined
      }
      footer={
        <>
          <Button density="mobile" variant="default" size="action" fullWidth onClick={onClose}>
            {t('kanban.done')}
          </Button>
          <Button
            density="mobile"
            variant="outline"
            size="action"
            fullWidth
            data-testid="mobile-kanban-open-orch-btn"
            onClick={onOpenOrchestration}
          >
            <Settings2 size={14} aria-hidden="true" />
            {t('kanban.orchestrationSettings')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {isMultiDevice ? (
          <div className="kanban-field">
            <span className="kanban-field-label">{t('kanban.deviceLabel')}</span>
            <OptionSwitcher
              variant="card"
              leadingStyle="tile"
              elevated={false}
              ariaLabel={t('kanban.deviceLabel')}
              data-testid="mobile-kanban-device-filter"
              value={gatewayFilter}
              onChange={onSelectGatewayFilter}
              className="max-h-44 overflow-y-auto"
              options={[
                {
                  value: 'all',
                  label: t('kanban.allDevices'),
                  leading: <Server size={16} />,
                },
                ...gateways.map((gw) => ({
                  value: gw.id,
                  label: gw.name,
                  leading: <Server size={16} />,
                })),
              ]}
            />
          </div>
        ) : null}
        <div className="kanban-field">
          <span className="kanban-field-label">{t('kanban.agentLabel')}</span>
          <BotSelector
            mode="filter"
            variant="list"
            listStyle="card"
            density="mobile"
            includeAll
            allLabel={t('kanban.allAgents')}
            profiles={filterBotOptions}
            value={botFilter}
            onChange={onChangeBotFilter}
            stripTestId="mobile-kanban-filter-bot-list"
            className="max-h-56 overflow-y-auto"
          />
        </div>
      </div>
    </ModalShell>
  );
}
