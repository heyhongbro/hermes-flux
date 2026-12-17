import * as React from 'react';
import { t } from '../../i18n/index.js';
import { normalizeReasoningScrubLevel } from '../../lib/reasoningDepthScrubber.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { ReasoningDepthBar } from '../primitives/ReasoningDepthBar.js';
import { ModelVendorIcon, ProviderVendorIcon, VendorIcon } from '../patterns/ModelSelector.js';
import {
  APPROVAL_MODES,
  formatContextLength,
  mountHorizontalSourceRailDom,
  normalizeApprovalMode,
  reasoningLevelLabel,
  resolveComposerPrimaryAction,
  resolveDockModelCapability,
  resolveDockModelLabel,
  resolveModelPickerRows,
  type ApprovalMode,
  type ComposerBadgeItem,
  type ComposerPhase,
  type InputAttachmentItem,
  type InputDockProps,
  type InputQueueControl,
  type InputQueuedItem,
  type MentionReferenceOption,
  type ModelPickerRow,
  type RollbackBannerView,
  type SlashCommandOption,
} from './inputDockModel.js';

const APPROVAL_LABEL_KEY = {
  manual: 'dock.approvalManual',
  smart: 'dock.approvalSmart',
  off: 'dock.approvalOff',
} as const;

const APPROVAL_HINT_KEY = {
  manual: 'dock.approvalManualHint',
  smart: 'dock.approvalSmartHint',
  off: 'dock.approvalOffHint',
} as const;

function approvalLabel(mode: ApprovalMode): string {
  return t(APPROVAL_LABEL_KEY[mode]);
}

function approvalHint(mode: ApprovalMode): string {
  return t(APPROVAL_HINT_KEY[mode]);
}

const noopScrubChange = (): void => {};

function ApprovalGlyph({ mode }: { mode: ApprovalMode }): React.ReactElement {
  if (mode === 'manual') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <rect x="4" y="10" width="16" height="10" rx="2" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
      </svg>
    );
  }
  if (mode === 'smart') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3 4.5 6v5.5c0 4.3 3 8.3 7.5 9.5 4.5-1.2 7.5-5.2 7.5-9.5V6L12 3Z" />
        <path d="m8.8 11.8 2.2 2.2 4.2-4.2" />
      </svg>
    );
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 5 7 7-7 7" />
      <path d="m13 5 7 7-7 7" />
    </svg>
  );
}

function SendGlyph(): React.ReactElement {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 5.5 19.5 12 9 18.5Z" />
      <path d="M9 12h5.2" />
    </svg>
  );
}

function StarGlyph({ filled }: { filled: boolean }): React.ReactElement {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={filled ? '1.6' : '1.8'}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

function FileGlyph({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

export function DockRollbackNoticeBar({ banner }: { banner?: RollbackBannerView | null }): React.ReactElement | null {
  if (!banner) return null;
  return (
    <div className="rollback-pending-banner dock-banner" data-rollback-pending="true" data-count={banner.removedCount}>
      <span className="dock-banner__body">
        <span className="dock-banner__glyph" aria-hidden="true">↺</span>
        <span className="dock-banner__text">
          {t('chat.rollbackArmed', { count: banner.removedCount, anchor: banner.anchorLabel })}
        </span>
      </span>
      <button className="rollback-banner-cancel dock-banner__action" data-action="rollback-cancel" type="button">
        {t('chat.rollbackCancel')}
      </button>
    </div>
  );
}

export function DockNoticeBar({ notice }: { notice?: string }): React.ReactElement | null {
  const clean = (notice || '').trim();
  if (!clean) return null;
  return (
    <div id="dock-notice" className="dock-banner" role="status">
      <span className="dock-banner__body">
        <span className="dock-banner__glyph" aria-hidden="true">ℹ</span>
        <span className="dock-banner__text">{clean}</span>
      </span>
      <Button
        id="dock-notice-close"
        variant="ghost"
        size="icon-xs"
        className="dock-banner__close"
        type="button"
        aria-label={t('dock.noticeClose')}
        title={t('dock.noticeClose')}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </Button>
    </div>
  );
}

export function DockQueueTray({ queued }: { queued?: InputQueuedItem[] }): React.ReactElement | null {
  if (!queued || queued.length === 0) return null;
  return (
    <div className="pending-queue-tray">
      <div className="pending-queue-tray__head">
        <span>{t('queue.title')} · {queued.length}</span>
      </div>
      {queued.map((item, idx) => {
        const shortText = item.text.length > 80 ? `${item.text.slice(0, 80)}…` : item.text;
        const controls: ReadonlyArray<InputQueueControl> = item.readOnly
          ? []
          : (item.controls ?? ['edit', 'steer', 'cancel']);
        return (
          <div
            key={item.id}
            className="pending-queue-row"
            data-queue-id={item.id}
            data-readonly={controls.length === 0 ? 'true' : undefined}
          >
            <span className="pending-queue-row__index">{idx + 1}</span>
            <span className="pending-queue-row__text" title={item.text}>{shortText}</span>
            {controls.length > 0 ? (
              <span className="pending-queue-row__actions">
                {controls.includes('edit') ? (
                  <button
                    className="queue-action-btn"
                    type="button"
                    data-action="queue-replace"
                    data-queue-id={item.id}
                    title={t('queue.edit')}
                    aria-label={t('queue.edit')}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3.5v11.5" />
                      <path d="m7.2 10.2 4.8 4.8 4.8-4.8" />
                      <path d="M4.5 20.5h15" />
                    </svg>
                  </button>
                ) : null}
                {controls.includes('steer') ? (
                  <button
                    className="queue-action-btn"
                    type="button"
                    data-action="queue-steer"
                    data-queue-id={item.id}
                    title={t('queue.interruptAndPush')}
                    aria-label={t('queue.interruptAndPush')}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" aria-hidden="true">
                      <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z" />
                    </svg>
                  </button>
                ) : null}
                {controls.includes('cancel') ? (
                  <button
                    className="queue-action-btn"
                    type="button"
                    data-action="queue-cancel"
                    data-queue-id={item.id}
                    title={t('queue.cancel')}
                    aria-label={t('queue.cancel')}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
                      <path d="M18 6 6 18M6 6l12 12" />
                    </svg>
                  </button>
                ) : null}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function DockAttachmentTray({ attachments }: { attachments?: InputAttachmentItem[] }): React.ReactElement | null {
  if (!attachments || attachments.length === 0) return null;
  return (
    <div className="composer-attach-rail">
      {attachments.map((att) => {
        const isImg = att.type === 'image';
        const removeBtn = (
          <button
            className="composer-attach__remove btn-remove-attachment"
            data-att-id={att.id}
            type="button"
            title={t('common.remove')}
            aria-label={t('common.remove')}
          >
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        );
        if (isImg) {
          return (
            <div key={att.id} className="composer-attachment-pill composer-attach-thumb" data-att-id={att.id}>
              {att.previewUrl ? (
                <img className="composer-attach-thumb__img" src={att.previewUrl} alt={att.name} />
              ) : (
                <span className="composer-attach-thumb__glyph" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <circle cx="8.5" cy="9.5" r="1.5" />
                    <path d="m21 16-5-5L5 20" />
                  </svg>
                </span>
              )}
              {removeBtn}
            </div>
          );
        }
        return (
          <div key={att.id} className="composer-attachment-pill composer-attach-file" data-att-id={att.id}>
            <span className="composer-attach-file__glyph" aria-hidden="true">
              <FileGlyph />
            </span>
            <span className="composer-attach-file__name" title={att.name}>{att.name}</span>
            {removeBtn}
          </div>
        );
      })}
    </div>
  );
}

export function DockComposerBadges({ badges }: { badges?: ComposerBadgeItem[] }): React.ReactElement | null {
  if (!badges || badges.length === 0) return null;
  return (
    <>
      {badges.map((b) => {
        if (b.type === 'command') {
          const cmdName = b.name.startsWith('/') ? b.name : `/${b.name}`;
          return (
            <span key={b.id} className="composer-badge-command" data-badge-id={b.id}>
              <span className="composer-badge-command__text">{cmdName}</span>
              <button
                type="button"
                className="composer-badge-command__remove"
                data-action="remove-badge"
                data-badge-id={b.id}
                title={t('dock.removeToken')}
                aria-label={t('dock.removeToken')}
              >
                ×
              </button>
            </span>
          );
        }
        const isMd = b.type === 'file' && /\.md$/i.test(b.path || b.name);
        return (
          <span
            key={b.id}
            className={`composer-badge-pill composer-badge-pill--${b.type}`}
            data-badge-id={b.id}
            title={b.path && b.path !== b.name ? b.path : undefined}
          >
            <span className="composer-badge-pill__icon" aria-hidden="true">
              {b.type === 'skill' ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                  <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                </svg>
              ) : b.type === 'file' ? (
                isMd ? (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect width="20" height="14" x="2" y="5" rx="2" />
                    <path d="M7 15V9l2.5 3L12 9v6" />
                    <path d="M17 9v6l-2-2" />
                    <path d="M17 15l2-2" />
                  </svg>
                ) : (
                  <FileGlyph size={14} />
                )
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 8V4H8" />
                  <rect width="16" height="12" x="4" y="8" rx="2" />
                  <path d="M2 14h2" />
                  <path d="M20 14h2" />
                  <path d="M15 13v2" />
                  <path d="M9 13v2" />
                </svg>
              )}
            </span>
            <span className="composer-badge-pill__text">{b.name}</span>
            <button
              type="button"
              className="composer-badge-pill__remove"
              data-action="remove-badge"
              data-badge-id={b.id}
              title={t('dock.removeToken')}
              aria-label={t('dock.removeToken')}
            >
              ×
            </button>
          </span>
        );
      })}
    </>
  );
}

export function DockSlashPopper({ items, open = false }: { items?: SlashCommandOption[]; open?: boolean }): React.ReactElement | null {
  if (!open || !items || items.length === 0) return null;
  return (
    <div className="composer-slash-popper composer-popper">
      <div className="composer-popper__head">
        <span className="composer-popper__head-title">
          <span className="composer-popper__prefix" aria-hidden="true">/</span> {t('dock.slashHeader')}
        </span>
        <span className="composer-popper__count">{items.length}</span>
      </div>
      <div className="composer-popper__list">
        {items.map((cmd, idx) => (
          <div
            key={`${cmd.name}-${idx}`}
            className="slash-item-option composer-popper__row"
            data-command={cmd.name}
            data-is-skill={cmd.isSkill ? 'true' : 'false'}
            data-replace-from={cmd.replaceFrom ?? ''}
            role="option"
            tabIndex={0}
          >
            <span className={`composer-popper__glyph${cmd.isSkill ? ' is-skill' : ''}`} aria-hidden="true">
              {cmd.isSkill ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                  <path d="M15 4 9 20" />
                </svg>
              )}
            </span>
            <span className="composer-popper__body">
              <span className="composer-popper__name">{cmd.name}</span>
              {cmd.description ? <span className="composer-popper__desc">{cmd.description}</span> : null}
            </span>
            <kbd className="composer-kbd composer-popper__enter-hint" aria-hidden="true">↵</kbd>
          </div>
        ))}
      </div>
      <div className="composer-popper__foot">
        <div className="composer-popper__hints">
          <span className="composer-popper__hint-item"><kbd className="composer-kbd">↑↓</kbd> {t('dock.popperNavigate')}</span>
          <span className="composer-popper__enter">
            <kbd className="composer-kbd">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 5v6a2 2 0 0 1-2 2H5" />
                <path d="m9 9-4 4 4 4" />
              </svg>
            </kbd>{' '}
            {t('dock.popperSelect')}
          </span>
        </div>
        <span className="composer-popper__hint-item"><kbd className="composer-kbd">Esc</kbd> {t('dock.popperClose')}</span>
      </div>
    </div>
  );
}

export function DockMentionPopper({ items, open = false }: { items?: MentionReferenceOption[]; open?: boolean }): React.ReactElement | null {
  if (!open || !items || items.length === 0) return null;
  return (
    <div className="composer-mention-popper composer-popper">
      <div className="composer-popper__head">
        <span className="composer-popper__head-title">
          <span className="composer-popper__prefix" aria-hidden="true">@</span> {t('dock.mentionHeader')}
        </span>
        <span className="composer-popper__count">{items.length}</span>
      </div>
      <div className="composer-popper__list">
        {items.map((m, idx) => {
          const isFile = m.type === 'file';
          return (
            <div
              key={`${m.type}-${m.name}-${idx}`}
              className="mention-item-option composer-popper__row"
              data-mention={m.name}
              data-type={m.type}
              role="option"
              tabIndex={0}
            >
              <span className="composer-popper__glyph" aria-hidden="true">
                {isFile ? <FileGlyph /> : <span className="composer-popper__avatar">{m.name.slice(0, 1)}</span>}
              </span>
              <span className="composer-popper__body">
                <span className="composer-popper__name">{m.name}</span>
                {m.detail ? (
                  <span className={`composer-popper__desc${isFile ? ' composer-popper__desc--mono' : ''}`}>
                    {m.detail}
                  </span>
                ) : null}
              </span>
              <kbd className="composer-kbd composer-popper__enter-hint" aria-hidden="true">↵</kbd>
            </div>
          );
        })}
      </div>
      <div className="composer-popper__foot">
        <div className="composer-popper__hints">
          <span className="composer-popper__hint-item"><kbd className="composer-kbd">↑↓</kbd> {t('dock.popperNavigate')}</span>
          <span className="composer-popper__enter">
            <kbd className="composer-kbd">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 5v6a2 2 0 0 1-2 2H5" />
                <path d="m9 9-4 4 4 4" />
              </svg>
            </kbd>{' '}
            {t('dock.popperSelect')}
          </span>
        </div>
        <span className="composer-popper__hint-item"><kbd className="composer-kbd">Esc</kbd> {t('dock.popperClose')}</span>
      </div>
    </div>
  );
}

export function DockModelSourceRail({ props }: { props: InputDockProps }): React.ReactElement {
  const allDetails = resolveModelPickerRows(props);
  const favorites = new Set(props.favoriteModels || []);
  const recents = props.recentModels || [];
  const favCount = allDetails.filter((d) => favorites.has(d.id)).length;
  const recentCount = recents.filter((id) => allDetails.some((d) => d.id === id)).length;

  const providerBuckets: Array<{ slug: string; name: string; count: number }> = [];
  const seen = new Map<string, { slug: string; name: string; count: number }>();
  for (const row of allDetails) {
    const slug = row.provider || 'OTHER';
    let bucket = seen.get(slug);
    if (!bucket) {
      bucket = { slug, name: row.providerName || slug, count: 0 };
      seen.set(slug, bucket);
      providerBuckets.push(bucket);
    }
    bucket.count += 1;
  }

  const activeTab = props.modelFilterTab ?? 'all';
  const activeProvider = activeTab === 'all' ? (props.modelProviderFilter ?? null) : null;
  const allActive = activeTab === 'all' && !activeProvider;

  return (
    <div className="model-source-rail">
      <div className="model-source-rail__scroll" role="tablist" aria-label={t('dock.selectModel')}>
        <button
          type="button"
          className={`model-dropdown__tab${allActive ? ' is-active' : ''}`}
          data-model-tab="all"
          role="tab"
          aria-selected={allActive}
        >
          <span>{t('dock.allModels')}</span>
          <span className="model-source-rail__count">{allDetails.length}</span>
        </button>
        <button
          type="button"
          className={`model-dropdown__tab${activeTab === 'fav' ? ' is-active' : ''}`}
          data-model-tab="fav"
          role="tab"
          aria-selected={activeTab === 'fav'}
        >
          <span>{t('dock.favorites')}</span>
          <span className="model-source-rail__count">{favCount}</span>
        </button>
        <button
          type="button"
          className={`model-dropdown__tab${activeTab === 'recent' ? ' is-active' : ''}`}
          data-model-tab="recent"
          role="tab"
          aria-selected={activeTab === 'recent'}
        >
          <span>{t('dock.recents')}</span>
          <span className="model-source-rail__count">{recentCount}</span>
        </button>
        {providerBuckets.length > 1
          ? providerBuckets.map((b) => {
              const isActive = activeProvider === b.slug;
              return (
                <button
                  key={b.slug}
                  type="button"
                  className={`model-source-rail__pill${isActive ? ' is-active' : ''}`}
                  data-provider-filter={b.slug}
                  aria-pressed={isActive}
                >
                  <ProviderVendorIcon providerSlug={b.slug} providerName={b.name} size={12} className="" suppressBadge />
                  <span>{b.name}</span>
                  <span className="model-source-rail__count">{b.count}</span>
                </button>
              );
            })
          : null}
      </div>
      <div className="model-source-rail__fade model-source-rail__fade--left" aria-hidden="true" />
      <div className="model-source-rail__fade model-source-rail__fade--right" aria-hidden="true" />
    </div>
  );
}

function ModelBadge({ text, variant }: { text: string; variant: 'model-option__badge--name' | 'model-option__badge--meta' }): React.ReactElement | null {
  if (!text) return null;
  return <span className={`model-option__badge ${variant}`}>{text}</span>;
}

function ModelItemRow({
  item,
  selectedModel,
  isFav,
}: {
  item: ModelPickerRow;
  selectedModel: string;
  isFav: boolean;
}): React.ReactElement {
  const isSelected = item.id === selectedModel;
  const contextBadge = item.contextLength ? formatContextLength(item.contextLength) : '';
  const locked = Boolean(item.unavailable);
  const lockHint = locked ? (item.providerWarning || t('dock.modelUnavailable')) : item.id;
  const metaBadge = [item.quant, item.context].filter(Boolean).join(' · ');

  return (
    <div
      className={`model-option${isSelected ? ' active' : ''}${locked ? ' is-locked' : ''}`}
      data-model={item.id}
      data-provider={item.provider}
      data-locked={locked ? 'true' : 'false'}
      title={lockHint}
      role="option"
      aria-selected={isSelected}
      aria-disabled={locked}
      tabIndex={0}
    >
      <span className="model-option__main">
        <span className="model-option__icon-well" aria-hidden="true">
          <VendorIcon vendorId={item.vendorId} label={item.vendor} size={14} className="" />
        </span>
        <span className="model-option__name">{item.name}</span>
        <ModelBadge text={item.variant} variant="model-option__badge--name" />
        <ModelBadge text={metaBadge} variant="model-option__badge--meta" />
      </span>
      <span className="model-option__trailing">
        {locked ? (
          <span className="model-option__badge model-option__badge--meta">{t('dock.modelLockedBadge')}</span>
        ) : null}
        {item.supportsVision ? (
          <span className="model-option__badge model-option__badge--meta">VISION</span>
        ) : null}
        {contextBadge ? <span className="model-option__context">{contextBadge}</span> : null}
        <span className={`btn-toggle-favorite model-option__fav${isFav ? ' is-on' : ''}`} data-model={item.id}>
          <StarGlyph filled={isFav} />
        </span>
        <span className="model-option__check-slot" aria-hidden="true">
          {isSelected ? (
            <span className="model-option__check">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            </span>
          ) : null}
        </span>
      </span>
    </div>
  );
}

export function DockModelPickerTree({ props }: { props: InputDockProps }): React.ReactElement {
  const query = (props.modelSearchQuery || '').trim().toLowerCase();
  const allDetails = resolveModelPickerRows(props);
  const favorites = new Set(props.favoriteModels || []);
  const recents = props.recentModels || [];
  const activeTab = query ? 'all' : (props.modelFilterTab ?? 'all');
  const providerFilter = !query && activeTab === 'all' ? (props.modelProviderFilter || null) : null;
  const collapsedSet = query || providerFilter ? new Set<string>() : new Set(props.collapsedProviders || []);

  const filtered = allDetails.filter((d) => {
    if (query) {
      return (
        d.id.toLowerCase().includes(query) ||
        d.name.toLowerCase().includes(query) ||
        d.provider.toLowerCase().includes(query) ||
        d.providerName.toLowerCase().includes(query)
      );
    }
    if (providerFilter) {
      return (d.provider || 'OTHER') === providerFilter;
    }
    return true;
  });

  const providerGroups: Record<string, typeof allDetails> = {};
  for (const d of filtered) {
    const p = d.provider || 'OTHER';
    if (!providerGroups[p]) providerGroups[p] = [];
    providerGroups[p].push(d);
  }

  const favoriteItems = allDetails.filter((d) => favorites.has(d.id));
  const recentItems = recents
    .map((rId) => allDetails.find((d) => d.id === rId))
    .filter((d): d is NonNullable<typeof d> => Boolean(d));

  if (activeTab === 'fav') {
    return favoriteItems.length > 0 ? (
      <div className="model-picker-section" role="group" aria-label={t('dock.favorites')}>
        {favoriteItems.map((item) => (
          <ModelItemRow key={`fav-tab-${item.provider}-${item.id}`} item={item} selectedModel={props.selectedModel} isFav />
        ))}
      </div>
    ) : (
      <div className="model-dropdown__empty">{t('dock.noModelMatch')}</div>
    );
  }

  if (activeTab === 'recent') {
    return recentItems.length > 0 ? (
      <div className="model-picker-section" role="group" aria-label={t('dock.recents')}>
        {recentItems.map((item) => (
          <ModelItemRow
            key={`recent-tab-${item.provider}-${item.id}`}
            item={item}
            selectedModel={props.selectedModel}
            isFav={favorites.has(item.id)}
          />
        ))}
      </div>
    ) : (
      <div className="model-dropdown__empty">{t('dock.noModelMatch')}</div>
    );
  }

  return (
    <>
      {!query && favoriteItems.length > 0 ? (
        <div className="model-picker-section" role="group" aria-label={t('dock.favorites')}>
          <div className="model-picker-section__head">
            <span className="model-picker-section__icon" aria-hidden="true">
              <StarGlyph filled />
            </span>
            <span>{t('dock.favorites')}</span>
          </div>
          {favoriteItems.map((item) => (
            <ModelItemRow key={`fav-${item.provider}-${item.id}`} item={item} selectedModel={props.selectedModel} isFav />
          ))}
        </div>
      ) : null}

      {!query && recentItems.length > 0 ? (
        <div className="model-picker-section" role="group" aria-label={t('dock.recents')}>
          <div className="model-picker-section__head">
            <span className="model-picker-section__icon" aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
            </span>
            <span>{t('dock.recents')}</span>
          </div>
          {recentItems.map((item) => (
            <ModelItemRow
              key={`recent-${item.provider}-${item.id}`}
              item={item}
              selectedModel={props.selectedModel}
              isFav={favorites.has(item.id)}
            />
          ))}
        </div>
      ) : null}

      {Object.keys(providerGroups).length > 0 ? (
        Object.entries(providerGroups).map(([providerSlug, models]) => {
          const displayName = models[0]?.providerName || providerSlug;
          const isCollapsed = collapsedSet.has(providerSlug);
          const searchForcedOpen = Boolean(query);
          return (
            <div key={providerSlug} className="model-provider-group" data-provider={providerSlug}>
              <div
                className="model-provider-group-header"
                data-provider={providerSlug}
                data-collapsed={isCollapsed ? 'true' : 'false'}
                data-search-open={searchForcedOpen ? 'true' : 'false'}
                role="button"
                tabIndex={0}
                aria-expanded={!isCollapsed}
                aria-disabled={searchForcedOpen}
              >
                <span className="model-provider-group-header__title">
                  <ProviderVendorIcon providerSlug={providerSlug} providerName={displayName} size={13} className="" suppressBadge />
                  <span>{displayName}</span>
                  <span className="model-provider-group-header__count">({models.length})</span>
                </span>
                <span className="model-provider-group-header__line" aria-hidden="true" />
                <span className="provider-accordion-arrow" aria-hidden="true">
                  {isCollapsed ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m9 6 6 6-6 6" />
                    </svg>
                  ) : (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  )}
                </span>
              </div>
              <div
                className="model-provider-items"
                role="group"
                aria-label={displayName}
                style={{ display: isCollapsed ? 'none' : 'block' }}
              >
                {models.map((item) => (
                  <ModelItemRow
                    key={`${providerSlug}-${item.id}`}
                    item={item}
                    selectedModel={props.selectedModel}
                    isFav={favorites.has(item.id)}
                  />
                ))}
              </div>
            </div>
          );
        })
      ) : (
        <div className="model-dropdown__empty">{t('dock.noModelMatch')}</div>
      )}
    </>
  );
}

/**
 * 桌面悬浮输入舱 (InputDock React Island)。
 *
 * 【设计意图】
 *   1. 使用持久挂载 React Root 替代 outerHTML 整块重建，彻底保护 textarea 与中文输入法（IME）选区；
 *   2. 首个子节点固定为无 React 子节点的 `[data-dock-external-slot]`，供存在感气泡与置底按钮条挂载，
 *      避免外部 insertBefore 与 React Fiber 协调冲突。
 */
export function InputDock(props: InputDockProps): React.ReactElement {
  const isStreaming = Boolean(props.isStreaming);
  const modelMenuOpen = Boolean(props.modelMenuOpen);
  const notice = (props.notice || '').trim();
  const phase: ComposerPhase = isStreaming ? 'running' : 'idle';
  const primary = resolveComposerPrimaryAction(phase);
  const approval = normalizeApprovalMode(props.approvalMode);
  const levelLabel = reasoningLevelLabel(normalizeReasoningScrubLevel(props.reasoningLevel));
  const capability = resolveDockModelCapability(props);
  const modelLabel = resolveDockModelLabel(props);
  const selectedRow = props.selectedModel
    ? (() => {
        const rows = resolveModelPickerRows(props);
        return (
          rows.find(
            (r) =>
              r.id === props.selectedModel &&
              (!props.currentProvider || r.provider === props.currentProvider),
          ) ?? rows.find((r) => r.id === props.selectedModel)
        );
      })()
    : undefined;
  const approvalTooltip = `${t('dock.approval')}: ${approvalLabel(approval)}`;
  const hasNotices = Boolean(props.rollbackBanner || notice);

  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const railMountRef = React.useRef<HTMLDivElement | null>(null);
  const [localHasDraft, setLocalHasDraft] = React.useState(false);

  React.useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof el.addEventListener !== 'function') return undefined;
    const sync = (): void => {
      setLocalHasDraft(Boolean(el.value.trim()));
    };
    sync();
    el.addEventListener('input', sync);
    return () => el.removeEventListener('input', sync);
  }, []);

  React.useEffect(() => {
    const el = searchInputRef.current;
    if (!el) return;
    const targetQuery = props.modelSearchQuery || '';
    if (targetQuery === '' && el.value !== '') {
      el.value = '';
    }
  }, [props.modelSearchQuery, modelMenuOpen]);

  React.useEffect(() => {
    const mount = railMountRef.current;
    if (!mount) return;
    mountHorizontalSourceRailDom(mount.querySelector<HTMLElement>('.model-source-rail'));
  });

  const onCommittedRef = React.useRef(props.onCommitted);
  onCommittedRef.current = props.onCommitted;
  React.useLayoutEffect(() => {
    const el = textareaRef.current;
    if (el) {
      const nextDraft = Boolean(el.value.trim());
      setLocalHasDraft((prev) => (prev === nextDraft ? prev : nextDraft));
    }
    onCommittedRef.current?.();
  });

  const effectiveHasDraft = Boolean(props.hasDraft) || localHasDraft || Boolean(props.attachments && props.attachments.length > 0) || Boolean(props.badges && props.badges.length > 0);
  const textareaPlaceholder = props.disabled
    ? t('dock.placeholderDisabled')
    : (props.badges && props.badges.length > 0 ? '' : t('dock.placeholder'));

  return (
    <div className="input-dock-container" data-phase={phase}>
      <div className="input-dock__external-slot" data-dock-external-slot="true" style={{ display: 'contents' }} />

      <DockQueueTray queued={props.queuedMessages} />

      {hasNotices ? (
        <div className="dock-notice-stack">
          <DockRollbackNoticeBar banner={props.rollbackBanner} />
          <DockNoticeBar notice={notice} />
        </div>
      ) : null}

      <DockAttachmentTray attachments={props.attachments} />

      <div className="input-card-box composer-dock">
        <div id="composer-popper-mount">
          <DockSlashPopper items={props.slashItems} open={props.slashPopperOpen} />
          <DockMentionPopper items={props.mentionItems} open={props.mentionPopperOpen} />
        </div>

        <div className="composer-dock__editor">
          <div className="composer-dock__inline-area">
            <div className="composer-dock__badges" id="dock-badges-mount">
              <DockComposerBadges badges={props.badges} />
            </div>
            <textarea
              ref={textareaRef}
              id="dock-prompt-input"
              className="composer-dock__textarea"
              rows={1}
              placeholder={textareaPlaceholder}
              disabled={Boolean(props.disabled)}
            />
          </div>
        </div>

        <div className="composer-dock__footer">
          <div className="composer-dock__footer-group">
            <Button
              id="dock-attach-file-btn"
              variant="ghost"
              size="icon-xs"
              className="composer-icon-btn"
              type="button"
              title={t('dock.attachTooltip')}
              aria-label={t('dock.attachTooltip')}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                <path d="M21.4 11.05 12.25 20.2a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.65 5.66l-9.2 9.19a2 2 0 0 1-2.82-2.83l8.48-8.48" />
              </svg>
            </Button>

            <div className="pill-dropdown-wrapper">
              <Button
                id="dock-approval-toggle-btn"
                variant="ghost"
                size="icon-xs"
                className="composer-icon-btn"
                type="button"
                title={approvalTooltip}
                aria-label={approvalTooltip}
                aria-haspopup="menu"
                aria-expanded="false"
              >
                <ApprovalGlyph mode={approval} />
              </Button>
              <div
                id="dock-approval-dropdown"
                className="composer-approval-menu"
                role="menu"
                aria-label={t('dock.approval')}
                style={{ display: 'none' }}
              >
                {APPROVAL_MODES.map((mode) => {
                  const on = mode === approval;
                  return (
                    <button
                      key={mode}
                      className={`composer-approval-option${on ? ' is-active' : ''}`}
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      data-mode={mode}
                    >
                      <span className="composer-approval-option__icon" aria-hidden="true">
                        <ApprovalGlyph mode={mode} />
                      </span>
                      <span className="composer-approval-option__text">
                        <span className="composer-approval-option__label">{approvalLabel(mode)}</span>
                        <span className="composer-approval-option__hint">{approvalHint(mode)}</span>
                      </span>
                      {on ? <span className="composer-approval-option__check" aria-hidden="true">✓</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="composer-dock__footer-group composer-dock__footer-group--end">
            <div className="pill-dropdown-wrapper">
              <button
                id="dock-model-selector-btn"
                className="composer-ctrl"
                type="button"
                title={`${modelLabel} / ${levelLabel}`}
                aria-haspopup="listbox"
                aria-expanded={modelMenuOpen}
              >
                {selectedRow ? (
                  <VendorIcon
                    vendorId={selectedRow.vendorId}
                    label={selectedRow.vendor}
                    title={selectedRow.vendor || undefined}
                    size={16}
                    className=""
                    suppressBadge
                  />
                ) : props.selectedModel ? (
                  <ModelVendorIcon
                    modelId={props.selectedModel}
                    providerName={props.currentProvider ?? ''}
                    size={16}
                    className=""
                    suppressBadge
                  />
                ) : (
                  <svg className="composer-ctrl__icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                    <rect x="4" y="4" width="16" height="16" rx="2" />
                    <rect x="9" y="9" width="6" height="6" />
                    <path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2" />
                  </svg>
                )}
                <span id="current-model-label" className="composer-ctrl__label">{modelLabel}</span>
                <span className="composer-ctrl__sep" aria-hidden="true">/</span>
                <span className="composer-ctrl__level">{levelLabel}</span>
                <span className="composer-ctrl__caret" aria-hidden="true">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m7 15 5 5 5-5" />
                    <path d="m7 9 5-5 5 5" />
                  </svg>
                </span>
              </button>

              <div
                id="dock-model-dropdown"
                className="model-dropdown-menu"
                style={{ display: modelMenuOpen ? 'block' : 'none' }}
                role="listbox"
                aria-label={t('dock.selectModel')}
              >
                <div ref={railMountRef} id="model-source-rail-mount">
                  <DockModelSourceRail props={props} />
                </div>

                <div className="model-dropdown__search">
                  <div className="model-dropdown__search-box">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="11" cy="11" r="7.5" />
                      <path d="m20 20-3.5-3.5" />
                    </svg>
                    <Input
                      ref={searchInputRef}
                      id="dock-model-search-input"
                      type="text"
                      variant="ghost"
                      size="sm"
                      className="h-auto px-0"
                      placeholder={t('dock.searchModel')}
                      defaultValue={props.modelSearchQuery || ''}
                      aria-label={t('dock.searchModel')}
                    />
                  </div>
                  <Button
                    id="btn-refresh-models"
                    variant="ghost"
                    size="icon-xs"
                    className="model-dropdown__refresh"
                    type="button"
                    title={t('dock.refresh')}
                    aria-label={t('dock.refresh')}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                      <path d="M21 3v6h-6" />
                    </svg>
                  </Button>
                </div>

                <div id="model-picker-scroll-list" className="model-dropdown__list" role="listbox" aria-label={t('dock.selectModel')}>
                  <DockModelPickerTree props={props} />
                </div>

                <div className="model-dropdown__reasoning-wrap">
                  <ReasoningDepthBar
                    id="dock-reasoning-scrubber"
                    active={modelMenuOpen}
                    className="model-dropdown__reasoning"
                    level={props.reasoningLevel}
                    supported={capability.supported}
                    canDisable={capability.canDisable}
                    onChange={props.onSelectReasoningLevel ?? noopScrubChange}
                  />
                </div>
              </div>
            </div>

            <div className="composer-action-stack">
              {primary === 'send' ? (
                <Button
                  id="dock-send-btn"
                  variant="ghost"
                  size="icon-xs"
                  className="composer-send"
                  type="button"
                  title={t('dock.send')}
                  aria-label={t('dock.send')}
                  disabled={Boolean(props.disabled)}
                  data-locked={props.disabled ? 'true' : undefined}
                >
                  <SendGlyph />
                </Button>
              ) : (
                <>
                  <Button
                    id="dock-queue-btn"
                    variant="ghost"
                    size="icon-xs"
                    className="composer-send"
                    type="button"
                    title={props.followUpMode === 'steer' ? t('dock.steerSubmit') : t('dock.queueSubmit')}
                    aria-label={props.followUpMode === 'steer' ? t('dock.steerSubmit') : t('dock.queueSubmit')}
                    hidden={!effectiveHasDraft}
                  >
                    <SendGlyph />
                  </Button>
                  <Button
                    id="dock-stop-btn"
                    variant="ghost"
                    size="icon-xs"
                    className="composer-stop"
                    type="button"
                    title={t('dock.stopTurn')}
                    aria-label={t('dock.stopTurn')}
                  >
                    <span className="composer-stop__block" aria-hidden="true" />
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
