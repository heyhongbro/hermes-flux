import * as React from 'react';
import { MessageSquarePlus, Settings2, Sparkles, SquareCheckBig } from 'lucide-react';
import {
  parseKanbanBoardKey,
  type KanbanBoardMeta,
  type KanbanGatewayCapabilities,
  type KanbanLoadState,
  type KanbanOrchestrationSettings,
  type KanbanProfileRosterItem,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select, type SelectGroup } from '../primitives/Select.js';
import { Textarea } from '../primitives/Textarea.js';
import { BotSelector, type BotSelectorOption } from '../patterns/BotSelector.js';
import {
  GatewayOptionContent,
  GatewayTriggerContent,
  type GatewaySwitcherItem,
} from '../patterns/GatewaySwitcher.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { OptionSwitcher } from '../patterns/OptionSwitcher.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';

export type KanbanCreateMode = 'direct' | 'decompose';

export interface KanbanCreateModalProps {
  readonly open: boolean;
  readonly mobile: boolean;
  readonly busy: boolean;
  readonly title: string;
  readonly body: string;
  readonly mode: KanbanCreateMode;
  readonly boardKey: string;
  readonly assignee: string;
  readonly fromChat?: boolean;
  readonly boardGroups: readonly SelectGroup[];
  readonly boards: readonly KanbanBoardMeta[];
  readonly isMultiDevice: boolean;
  readonly gatewayById: ReadonlyMap<string, GatewaySwitcherItem>;
  readonly assigneeOptions: readonly BotSelectorOption[];
  readonly orchestrationByGateway?: Readonly<Record<string, KanbanLoadState<KanbanOrchestrationSettings>>>;
  readonly rosterByGateway?: Readonly<Record<string, KanbanLoadState<readonly KanbanProfileRosterItem[]>>>;
  readonly capabilitiesByGateway?: Readonly<Record<string, KanbanGatewayCapabilities>>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onChangeTitle: (value: string) => void;
  readonly onChangeBody: (value: string) => void;
  readonly onChangeMode: (mode: KanbanCreateMode) => void;
  readonly onChangeBoardKey: (key: string) => void;
  readonly onChangeAssignee: (id: string) => void;
  readonly onOpenOrchestration: (gatewayId?: string) => void;
  readonly onAutoDescribeEmptyAndSubmit?: (gatewayId: string, emptyProfiles: readonly string[]) => Promise<void>;
  readonly onLoadOrchestration?: (gatewayId: string) => Promise<void> | void;
  readonly onSubmit: () => void;
}

export function KanbanCreateModal({
  open,
  mobile,
  busy,
  title,
  body,
  mode,
  boardKey,
  assignee,
  fromChat = false,
  boardGroups,
  boards,
  isMultiDevice,
  gatewayById,
  assigneeOptions,
  orchestrationByGateway,
  rosterByGateway,
  capabilitiesByGateway,
  onOpenChange,
  onChangeTitle,
  onChangeBody,
  onChangeMode,
  onChangeBoardKey,
  onChangeAssignee,
  onOpenOrchestration,
  onAutoDescribeEmptyAndSubmit,
  onLoadOrchestration,
  onSubmit,
}: KanbanCreateModalProps): React.ReactElement | null {
  const [coldStartBusy, setColdStartBusy] = React.useState(false);
  const titleInputId = React.useId();
  const bodyInputId = React.useId();
  const boardFieldId = React.useId();
  const assigneeFieldId = React.useId();

  const parsedBoard = parseKanbanBoardKey(boardKey);
  const targetGwId = parsedBoard?.gatewayId;
  const orchState = targetGwId ? orchestrationByGateway?.[targetGwId] : undefined;
  const rosterState = targetGwId ? rosterByGateway?.[targetGwId] : undefined;
  const caps = targetGwId ? capabilitiesByGateway?.[targetGwId] : undefined;
  const decomposeUnsupported = caps?.decompose === 'unsupported';

  React.useEffect(() => {
    if (!open || mode !== 'decompose' || !targetGwId || !onLoadOrchestration) return;
    if (!orchState || orchState.status === 'idle') {
      void onLoadOrchestration(targetGwId);
    }
  }, [open, mode, targetGwId, orchState, onLoadOrchestration]);

  if (!open) return null;

  const orchData = orchState?.status === 'ready' ? orchState.data : undefined;
  const rawOrchId = orchData?.orchestratorProfile || orchData?.resolvedOrchestrator;
  const matchedOrchProfile = rawOrchId
    ? assigneeOptions.find((opt) => opt.id.toLowerCase() === rawOrchId.toLowerCase())
    : undefined;
  const orchestratorName =
    matchedOrchProfile?.displayName ||
    rawOrchId ||
    t('kanban.defaultOrchestratorName');

  const roster = rosterState?.status === 'ready' ? rosterState.data : [];
  const emptyNonDefaultProfiles =
    roster.length >= 2
      ? roster.filter((p) => !p.isDefault && !p.description.trim()).map((p) => p.name)
      : [];
  const nonDefaultProfiles = roster.filter((p) => !p.isDefault);
  const showColdStart =
    mode === 'decompose' &&
    !decomposeUnsupported &&
    Boolean(targetGwId) &&
    nonDefaultProfiles.length > 0 &&
    emptyNonDefaultProfiles.length === nonDefaultProfiles.length;

  const submitDisabled =
    busy || coldStartBusy || !title.trim() || (mode === 'decompose' && decomposeUnsupported);

  const density = mobile ? 'mobile' : 'desktop';

  const handleColdStartAuto = async (): Promise<void> => {
    if (!targetGwId || !onAutoDescribeEmptyAndSubmit || coldStartBusy) return;
    setColdStartBusy(true);
    try {
      await onAutoDescribeEmptyAndSubmit(targetGwId, emptyNonDefaultProfiles);
    } finally {
      setColdStartBusy(false);
    }
  };

  return (
    <ModalShell
      open
      onOpenChange={onOpenChange}
      mobileSheet={mobile}
      showClose={!mobile}
      portal={false}
      size={mobile ? 'flow' : 'lg'}
      maxHeight={mobile ? 'lg' : undefined}
      data-testid="kanban-create-modal"
      title={t('kanban.createTitle')}
      srDescription={t('kanban.createTitle')}
      footer={
        mobile ? (
          <div className="flex w-full items-center gap-2">
            <Button
              density="mobile"
              variant="outline"
              size="action"
              className="shrink-0 whitespace-nowrap"
              onClick={() => onOpenChange(false)}
            >
              {t('kanban.cancel')}
            </Button>
            <Button
              density="mobile"
              variant="default"
              size="action"
              className="flex-1 whitespace-nowrap"
              data-testid="mobile-kanban-create-submit-btn"
              disabled={submitDisabled}
              onClick={onSubmit}
            >
              {mode === 'decompose' ? t('kanban.decomposeBtn') : t('kanban.actionDispatchTask')}
            </Button>
          </div>
        ) : (
          <>
            <Button variant="outline" size="action" onClick={() => onOpenChange(false)}>
              {t('kanban.cancel')}
            </Button>
            <Button
              variant="default"
              size="action"
              disabled={submitDisabled}
              data-testid="kanban-create-submit-btn"
              onClick={onSubmit}
            >
              {mode === 'decompose' ? t('kanban.decomposeBtn') : t('kanban.actionDispatchTask')}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {fromChat ? (
          <div className="kanban-meta-chip" data-testid="kanban-draft-from-chat-pill">
            <MessageSquarePlus size={12} aria-hidden="true" />
            <span>{t('kanban.draftFromChatHint')}</span>
          </div>
        ) : null}

        <SegmentedControl<KanbanCreateMode>
          ariaLabel={t('kanban.createTitle')}
          density={density}
          fullWidth
          value={mode}
          onChange={onChangeMode}
          options={[
            {
              value: 'direct',
              label: t('kanban.modeDirect'),
              testId: mobile ? 'mobile-kanban-create-mode-direct' : 'kanban-create-mode-direct',
            },
            {
              value: 'decompose',
              label: t('kanban.modeDecompose'),
              testId: mobile ? 'mobile-kanban-create-mode-decompose' : 'kanban-create-mode-decompose',
            },
          ]}
        />

        <div className="kanban-field">
          <label htmlFor={titleInputId} className="kanban-field-label">{t('kanban.createTitleLabel')}</label>
          <Input
            id={titleInputId}
            density={density}
            value={title}
            placeholder={t('kanban.createTitlePlaceholder')}
            data-testid={mobile ? 'mobile-kanban-create-title-input' : 'kanban-create-title-input'}
            onChange={(e) => onChangeTitle(e.target.value)}
          />
        </div>

        <div className="kanban-field">
          <label htmlFor={bodyInputId} className="kanban-field-label">{t('kanban.createBodyLabel')}</label>
          <Textarea
            id={bodyInputId}
            size="sm"
            value={body}
            placeholder={t('kanban.createBodyPlaceholder')}
            data-testid={mobile ? 'mobile-kanban-create-body-input' : 'kanban-create-body-input'}
            onChange={(e) => onChangeBody(e.target.value)}
          />
        </div>

        {boardGroups.some((g) => g.options.length > 0) && (isMultiDevice || boards.length > 1) ? (
          <div className="kanban-field">
            <label htmlFor={boardFieldId} className="kanban-field-label">{t('kanban.targetBoardLabel')}</label>
            {mobile ? (
              <OptionSwitcher
                id={boardFieldId}
                variant="card"
                leadingStyle="tile"
                elevated={false}
                ariaLabel={t('kanban.targetBoardLabel')}
                data-testid="mobile-kanban-create-board-select"
                value={boardKey}
                onChange={onChangeBoardKey}
                className="max-h-44 overflow-y-auto"
                options={boardGroups.flatMap((group) =>
                  group.options.map((opt) => {
                    const parsed = parseKanbanBoardKey(opt.value);
                    const gw = isMultiDevice && parsed ? gatewayById.get(parsed.gatewayId) : undefined;
                    const board = parsed
                      ? boards.find((b) => b.gatewayId === parsed.gatewayId && b.slug === parsed.boardSlug)
                      : undefined;
                    return {
                      value: opt.value,
                      label: board?.name ?? opt.label,
                      description: gw ? gw.name : undefined,
                      leading: <SquareCheckBig size={16} />,
                    };
                  }),
                )}
              />
            ) : (
              <Select
                id={boardFieldId}
                density="desktop"
                size="sm"
                data-testid="kanban-create-board-select"
                value={boardKey}
                onChange={onChangeBoardKey}
                ariaLabel={t('kanban.targetBoardLabel')}
                contentClassName="w-72"
                groups={[...boardGroups]}
                renderValue={(val) => {
                  const parsed = parseKanbanBoardKey(val);
                  const gw = isMultiDevice && parsed ? gatewayById.get(parsed.gatewayId) : undefined;
                  const board = parsed
                    ? boards.find((b) => b.gatewayId === parsed.gatewayId && b.slug === parsed.boardSlug)
                    : undefined;
                  return gw ? (
                    <GatewayTriggerContent gateway={gw} extraLabel={board?.name} />
                  ) : (
                    <span className="truncate">{board?.name ?? val}</span>
                  );
                }}
                renderOption={(opt) => {
                  const parsed = parseKanbanBoardKey(opt.value);
                  const gw = isMultiDevice && parsed ? gatewayById.get(parsed.gatewayId) : undefined;
                  const board = parsed
                    ? boards.find((b) => b.gatewayId === parsed.gatewayId && b.slug === parsed.boardSlug)
                    : undefined;
                  return gw ? (
                    <GatewayOptionContent gateway={gw} mobile={false} extraLabel={board?.name} showHost={false} />
                  ) : (
                    <span className="truncate">{opt.label}</span>
                  );
                }}
              />
            )}
          </div>
        ) : null}

        {mode === 'direct' ? (
          assigneeOptions.length > 0 ? (
            <div className="kanban-field">
              <label htmlFor={assigneeFieldId} className="kanban-field-label">{t('kanban.agentLabel')}</label>
              {mobile ? (
                <BotSelector
                  id={assigneeFieldId}
                  mode="single"
                  variant="list"
                  listStyle="card"
                  density="mobile"
                  includeAll={false}
                  ariaLabel={t('kanban.agentLabel')}
                  profiles={assigneeOptions}
                  value={assignee}
                  onChange={onChangeAssignee}
                  stripTestId="mobile-kanban-create-assignee-list"
                  className="max-h-48 overflow-y-auto"
                />
              ) : (
                <BotSelector
                  id={assigneeFieldId}
                  mode="single"
                  variant="select"
                  density="desktop"
                  includeAll={false}
                  ariaLabel={t('kanban.agentLabel')}
                  profiles={assigneeOptions}
                  value={assignee}
                  onChange={onChangeAssignee}
                  selectTestId="kanban-create-assignee-select"
                  className="w-full"
                  contentClassName="w-72"
                />
              )}
            </div>
          ) : null
        ) : (
          <div className="kanban-orch-chip" data-testid="kanban-orchestrator-chip">
            <div className="kanban-orch-chip-main">
              <Sparkles size={14} aria-hidden="true" />
              <span>{t('kanban.orchestratorChip', { name: orchestratorName })}</span>
            </div>
            <Button
              type="button"
              density={density}
              variant="ghost"
              size="xs"
              className="shrink-0 whitespace-nowrap"
              data-testid="kanban-create-open-orch-btn"
              onClick={() => onOpenOrchestration(targetGwId)}
            >
              <Settings2 size={12} aria-hidden="true" />
              {t('kanban.orchestrationSettings')}
            </Button>
          </div>
        )}

        {mode === 'decompose' && decomposeUnsupported ? (
          <div className="kanban-decision is-warning" data-testid="kanban-decompose-unsupported-notice">
            <p className="kanban-decision-desc">{t('kanban.decomposeUnsupported')}</p>
          </div>
        ) : null}

        {showColdStart ? (
          <div className="kanban-decision is-info" data-testid="kanban-cold-start-banner">
            <div className="kanban-decision-title">
              <Badge variant="info" size="status">{t('kanban.modeDecompose')}</Badge>
            </div>
            <p className="kanban-decision-desc">{t('kanban.coldStartPrompt')}</p>
            <div className="kanban-decision-actions">
              {onAutoDescribeEmptyAndSubmit ? (
                <Button
                  type="button"
                  density={density}
                  variant="default"
                  size="xs"
                  disabled={coldStartBusy || busy || !title.trim()}
                  data-testid="kanban-cold-start-auto-btn"
                  onClick={() => void handleColdStartAuto()}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  {t('kanban.coldStartAutoBtn')}
                </Button>
              ) : null}
              <Button
                type="button"
                density={density}
                variant="outline"
                size="xs"
                disabled={coldStartBusy || busy || !title.trim()}
                data-testid="kanban-cold-start-direct-btn"
                onClick={onSubmit}
              >
                {t('kanban.coldStartDirectBtn')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </ModalShell>
  );
}
