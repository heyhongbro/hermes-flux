import {
  formatModelDisplayName,
  modelLabelFromCatalog,
  parseModelDisplay,
  type ModelCatalogEntry,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import type { FollowUpMode } from '../../tokens/followUpMode.js';
import {
  resolveModelReasoningCapability,
  type ModelReasoningCapability,
  type ReasoningScrubLevel,
} from '../../lib/reasoningDepthScrubber.js';

export interface InputAttachmentItem {
  id: string;
  name: string;
  label?: string;
  type: 'image' | 'file' | 'pdf';
  previewUrl?: string;
  sizeBytes?: number;
  filePath?: string;
  contentBase64?: string;
  rawFile?: File;
}

export type InputQueueControl = 'edit' | 'steer' | 'cancel';

export interface InputQueuedItem {
  id: string;
  text: string;
  model?: string;
  attachmentsCount?: number;
  controls?: ReadonlyArray<InputQueueControl>;
  readOnly?: boolean;
  steering?: boolean;
}

export interface SlashCommandOption {
  name: string;
  description: string;
  isSkill?: boolean;
  replaceFrom?: number;
}

export interface MentionReferenceOption {
  type: 'file' | 'agent';
  name: string;
  detail?: string;
  avatar?: string;
}

export interface RollbackBannerView {
  removedCount: number;
  anchorLabel: string;
}

export interface ComposerBadgeItem {
  id: string;
  type: 'command' | 'file' | 'skill' | 'agent';
  name: string;
  path?: string;
  rawText: string;
}

export const APPROVAL_MODES = ['manual', 'smart', 'off'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export type ComposerPhase = 'idle' | 'running';
export type ComposerPrimaryAction = 'send' | 'stop';

export interface InputDockProps {
  selectedModel: string;
  models?: string[];
  modelDetails?: Array<{
    id: string;
    provider: string;
    name: string;
    displayName: string;
    contextLength?: number;
    supportsVision?: boolean;
  }>;
  modelCatalog?: ModelCatalogEntry[];
  currentProvider?: string;
  favoriteModels?: string[];
  recentModels?: string[];
  modelSearchQuery?: string;
  modelFilterTab?: 'all' | 'fav' | 'recent';
  modelProviderFilter?: string | null;
  collapsedProviders?: string[];
  reasoningLevel: 'default' | 'none' | 'low' | 'high' | 'max' | 'off' | 'medium';
  reasoningSupported?: boolean;
  reasoningCanDisable?: boolean;
  approvalMode: ApprovalMode | 'auto' | 'ask' | 'sandbox';
  isStreaming: boolean;
  hasDraft?: boolean;
  disabled?: boolean;
  modelMenuOpen?: boolean;
  notice?: string;
  attachments?: InputAttachmentItem[];
  queuedMessages?: InputQueuedItem[];
  followUpMode?: FollowUpMode;
  slashPopperOpen?: boolean;
  slashItems?: SlashCommandOption[];
  mentionPopperOpen?: boolean;
  mentionItems?: MentionReferenceOption[];
  badges?: ComposerBadgeItem[];
  rollbackBanner?: RollbackBannerView | null;
  onSelectReasoningLevel?: (level: ReasoningScrubLevel) => void;
  onCommitted?: () => void;
}

export interface ModelPickerRow {
  id: string;
  provider: string;
  providerName: string;
  name: string;
  displayName: string;
  variant: string;
  quant: string;
  context: string;
  route: string;
  date: string;
  vendor: string;
  vendorId: string;
  contextLength?: number;
  supportsVision?: boolean;
  unavailable?: boolean;
  featured?: boolean;
  providerWarning?: string;
}

export interface RenderInputDockSnapshot {
  selectedModel: string;
  currentProvider?: string;
  modelCatalogHash?: string;
  reasoningLevel: string;
  approvalMode: string;
  isStreaming: boolean;
  disabled: boolean;
  modelMenuOpen: boolean;
  notice: string;
  modelCount: number;
  modelSearchQuery: string;
  recentModelsHash: string;
  favoriteModelsHash: string;
  attachmentsCount?: number;
  attachmentsHash?: string;
  rollbackArmedHash?: string;
  hasDraft?: boolean;
  queuedHash?: string;
  followUpMode?: FollowUpMode;
}

export function normalizeReasoningLevel(
  level: InputDockProps['reasoningLevel'] | '' | undefined,
): 'default' | 'none' | 'low' | 'high' | 'max' {
  switch (level) {
    case 'none':
    case 'off':
      return 'none';
    case 'low':
      return 'low';
    case 'medium':
    case 'high':
      return 'high';
    case 'max':
      return 'max';
    default:
      return 'default';
  }
}

export function normalizeApprovalMode(mode?: string): ApprovalMode {
  if (mode === 'manual' || mode === 'smart' || mode === 'off') return mode;
  if (mode === 'sandbox') return 'manual';
  if (mode === 'auto') return 'off';
  return 'smart';
}

export function resolveComposerPrimaryAction(phase: ComposerPhase): ComposerPrimaryAction {
  return phase === 'running' ? 'stop' : 'send';
}

export function reasoningLevelLabel(level: InputDockProps['reasoningLevel'] | '' | undefined): string {
  switch (normalizeReasoningLevel(level)) {
    case 'none':
      return t('dock.reasoningNone');
    case 'low':
      return t('dock.reasoningLow');
    case 'high':
      return t('dock.reasoningHigh');
    case 'max':
      return t('dock.reasoningMax');
    default:
      return t('dock.reasoningDefault');
  }
}

export function formatContextLength(tokens?: number): string {
  if (!tokens || typeof tokens !== 'number') return '';
  if (tokens >= 1000000) {
    const millions = (tokens / 1000000).toFixed(1).replace(/\.0$/, '');
    return `${millions}M`;
  }
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(0)}K`;
  }
  return String(tokens);
}

export function resolveDockModelCapability(
  props: Pick<
    InputDockProps,
    'modelCatalog' | 'selectedModel' | 'currentProvider' | 'reasoningSupported' | 'reasoningCanDisable'
  >,
): ModelReasoningCapability {
  const cleanModel = (props.selectedModel || '').trim();
  const catalog = Array.isArray(props.modelCatalog) ? props.modelCatalog : [];
  const matched = cleanModel
    ? (props.currentProvider
        ? catalog.find((e) => e.id === cleanModel && e.providerSlug === props.currentProvider)
        : undefined) ?? catalog.find((e) => e.id === cleanModel)
    : undefined;
  const inferred = resolveModelReasoningCapability(matched);
  return {
    supported: props.reasoningSupported ?? inferred.supported,
    canDisable: props.reasoningCanDisable ?? inferred.canDisable,
  };
}

export function resolveDockModelLabel(
  props: Pick<InputDockProps, 'selectedModel' | 'modelCatalog' | 'currentProvider'>,
): string {
  const { selectedModel } = props;
  if (!selectedModel) return t('dock.selectModel');

  if (props.modelCatalog && props.modelCatalog.length > 0) {
    return modelLabelFromCatalog(props.modelCatalog, selectedModel, props.currentProvider ?? '');
  }

  return formatModelDisplayName(selectedModel) || selectedModel;
}

export function resolveModelPickerRows(
  props: Pick<InputDockProps, 'modelCatalog' | 'modelDetails' | 'models'>,
): ModelPickerRow[] {
  if (props.modelCatalog && props.modelCatalog.length > 0) {
    return props.modelCatalog.map((entry) => ({
      id: entry.id,
      provider: entry.providerSlug,
      providerName: entry.providerName,
      name: entry.name,
      displayName: entry.displayName,
      variant: entry.variant,
      quant: entry.quant,
      context: entry.context,
      route: entry.route,
      date: entry.date,
      vendor: entry.vendor,
      vendorId: entry.vendorId ?? '',
      contextLength: entry.contextLength,
      supportsVision: entry.supportsVision,
      unavailable: entry.unavailable,
      featured: entry.featured,
      providerWarning: entry.providerWarning,
    }));
  }

  if (props.modelDetails && props.modelDetails.length > 0) {
    return props.modelDetails.map((detail) => {
      const parts = parseModelDisplay(detail.id, detail.provider);
      return {
        id: detail.id,
        provider: detail.provider,
        providerName: detail.provider || 'DEFAULT',
        name: parts.name || detail.name,
        displayName: parts.name,
        variant: parts.variant,
        quant: parts.quant,
        context: parts.context,
        route: parts.route,
        date: parts.date,
        vendor: parts.vendor,
        vendorId: parts.vendorId,
        contextLength: detail.contextLength,
        supportsVision: detail.supportsVision,
      };
    });
  }

  const ids = props.models && props.models.length > 0 ? props.models : [];
  return ids.map((id) => {
    const parts = parseModelDisplay(id);
    return {
      id,
      provider: 'DEFAULT',
      providerName: 'DEFAULT',
      name: parts.name || id,
      displayName: parts.name || id,
      variant: parts.variant,
      quant: parts.quant,
      context: parts.context,
      route: parts.route,
      date: parts.date,
      vendor: parts.vendor,
      vendorId: parts.vendorId,
    };
  });
}

/** 挂载原生 DOM 横滑滚轮、拖拽与两侧渐隐遮罩到 `.model-source-rail`。 */
export function mountHorizontalSourceRailDom(railEl: HTMLElement | null): void {
  if (!railEl || typeof railEl.querySelector !== 'function') return;
  const scroller = railEl.querySelector<HTMLElement>('.model-source-rail__scroll');
  if (!scroller || typeof scroller.addEventListener !== 'function') return;

  const updateFades = (): void => {
    const canLeft = scroller.scrollLeft > 4;
    const canRight = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 4;
    railEl.classList?.toggle('can-left', canLeft);
    railEl.classList?.toggle('can-right', canRight);
  };
  updateFades();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(updateFades);
  }

  if (scroller.dataset?.railBound === 'true') return;
  if (scroller.dataset) scroller.dataset.railBound = 'true';

  scroller.addEventListener('scroll', updateFades, { passive: true });
  scroller.addEventListener(
    'wheel',
    (ev: WheelEvent) => {
      if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
      if (scroller.scrollWidth <= scroller.clientWidth) return;
      ev.preventDefault();
      scroller.scrollLeft += ev.deltaY;
      updateFades();
    },
    { passive: false },
  );

  let dragging = false;
  let moved = false;
  let startX = 0;
  let scrollStart = 0;
  scroller.addEventListener('pointerdown', (ev: PointerEvent) => {
    dragging = true;
    moved = false;
    startX = ev.clientX;
    scrollStart = scroller.scrollLeft;
    scroller.classList?.add('is-dragging');
  });
  scroller.addEventListener('pointermove', (ev: PointerEvent) => {
    if (!dragging) return;
    const dx = ev.clientX - startX;
    if (Math.abs(dx) > 4) moved = true;
    scroller.scrollLeft = scrollStart - dx;
    updateFades();
  });
  const endDrag = (): void => {
    if (!dragging) return;
    dragging = false;
    scroller.classList?.remove('is-dragging');
    if (moved) {
      const suppress = (ev: Event): void => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      scroller.addEventListener('click', suppress, { capture: true, once: true });
      if (typeof setTimeout === 'function') {
        setTimeout(() => scroller.removeEventListener('click', suppress, { capture: true }), 50);
      }
    }
  };
  scroller.addEventListener('pointerup', endDrag);
  scroller.addEventListener('pointercancel', endDrag);
}

/** 仅在影响输入舱外框/菜单状态的快照字段变化时重渲染 React 岛。 */
export function hasDockSnapshotChanged(
  last: RenderInputDockSnapshot | null | undefined,
  curr: RenderInputDockSnapshot,
): boolean {
  if (!last) return true;
  return (
    last.selectedModel !== curr.selectedModel ||
    last.currentProvider !== curr.currentProvider ||
    last.reasoningLevel !== curr.reasoningLevel ||
    last.approvalMode !== curr.approvalMode ||
    last.isStreaming !== curr.isStreaming ||
    last.disabled !== curr.disabled ||
    last.modelMenuOpen !== curr.modelMenuOpen ||
    last.notice !== curr.notice ||
    last.modelCount !== curr.modelCount ||
    last.modelCatalogHash !== curr.modelCatalogHash ||
    last.modelSearchQuery !== curr.modelSearchQuery ||
    last.recentModelsHash !== curr.recentModelsHash ||
    last.favoriteModelsHash !== curr.favoriteModelsHash ||
    last.attachmentsCount !== curr.attachmentsCount ||
    last.attachmentsHash !== curr.attachmentsHash ||
    last.rollbackArmedHash !== curr.rollbackArmedHash ||
    last.queuedHash !== curr.queuedHash ||
    last.followUpMode !== curr.followUpMode
  );
}
