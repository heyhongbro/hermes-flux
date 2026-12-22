import * as React from 'react';
import { ArrowLeftRight, Camera, Check, Copy, Pencil, Plus, Server, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import {
  BotRosterList,
  type BotRosterGatewayOption,
  type BotRosterItem,
} from '../patterns/BotRosterList.js';

export interface BotProfileHeaderProps {
  readonly density: 'desktop' | 'mobile';
  readonly botId: string;
  readonly displayName: string;
  /** 草稿中的原始展示名（允许空串，供桌面内联编辑使用）。 */
  readonly draftDisplayName?: string;
  readonly avatar?: string;
  readonly gatewayName?: string;
  readonly isDefault: boolean;
  readonly originalIsDefault?: boolean;
  readonly isDirty: boolean;
  readonly isOffline: boolean;
  readonly disabled?: boolean;
  readonly onOpenAvatar: () => void;
  /** 桌面端头部集成编辑能力：内联改名、设为默认、复制 ID。 */
  readonly onDisplayNameChange?: (value: string) => void;
  readonly onDefaultChange?: (checked: boolean) => void;
  readonly onCopyId?: () => void;
  /** 桌面端「切换 BOT」与「新建 BOT」动作区配置。 */
  readonly rosterItems?: readonly BotRosterItem[];
  readonly rosterGateways?: readonly BotRosterGatewayOption[];
  readonly activeRosterKey?: string;
  readonly pickerOpen?: boolean;
  readonly onPickerOpenChange?: (open: boolean) => void;
  readonly onSelectRosterBot?: (item: BotRosterItem) => void;
  readonly onCreateBot?: () => void;
}

const PICKER_WIDTH_PX = 368;
const PICKER_EDGE_MARGIN_PX = 12;

/**
 * BOT 身份头部（桌面端 80px 圆形头像 + 切换/新建动作；移动端 72px 圆形头像）。
 */
export function BotProfileHeader({
  density,
  botId,
  displayName,
  draftDisplayName,
  avatar,
  gatewayName,
  isDefault,
  originalIsDefault,
  isDirty,
  isOffline,
  disabled = false,
  onOpenAvatar,
  onDisplayNameChange,
  onDefaultChange,
  onCopyId,
  rosterItems = [],
  rosterGateways = [],
  activeRosterKey = '',
  pickerOpen: controlledPickerOpen,
  onPickerOpenChange,
  onSelectRosterBot,
  onCreateBot,
}: BotProfileHeaderProps): React.ReactElement {
  const isMobile = density === 'mobile';
  const [editingName, setEditingName] = React.useState(false);
  const nameBeforeEditRef = React.useRef('');
  const nameInputRef = React.useRef<HTMLInputElement | null>(null);
  const nameEditBtnRef = React.useRef<HTMLSpanElement | null>(null);

  React.useEffect(() => {
    setEditingName(false);
  }, [botId, activeRosterKey, isOffline]);

  React.useEffect(() => {
    if (!editingName) return;
    const frameId =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => {
            const el = nameInputRef.current;
            if (el) {
              el.focus({ preventScroll: true });
              el.setSelectionRange?.(el.value.length, el.value.length);
            }
          })
        : 0;
    return () => {
      if (frameId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
    };
  }, [editingName]);

  const startEditName = (): void => {
    if (disabled || isOffline || !onDisplayNameChange) return;
    nameBeforeEditRef.current = draftDisplayName ?? displayName;
    setEditingName(true);
  };

  const commitEditName = (): void => {
    setEditingName(false);
    nameEditBtnRef.current?.querySelector('button')?.focus({ preventScroll: true });
  };

  const cancelEditName = (): void => {
    onDisplayNameChange?.(nameBeforeEditRef.current);
    setEditingName(false);
    nameEditBtnRef.current?.querySelector('button')?.focus({ preventScroll: true });
  };
  const [internalPickerOpen, setInternalPickerOpen] = React.useState(false);
  const pickerOpen = controlledPickerOpen ?? internalPickerOpen;
  const setPickerOpen = React.useCallback(
    (next: boolean): void => {
      if (controlledPickerOpen === undefined) {
        setInternalPickerOpen(next);
      }
      onPickerOpenChange?.(next);
    },
    [controlledPickerOpen, onPickerOpenChange],
  );

  const [searchQuery, setSearchQuery] = React.useState('');
  const [gatewayScope, setGatewayScope] = React.useState('all');
  const [pickerPos, setPickerPos] = React.useState<{ top: number; left: number }>({ top: 160, left: 24 });

  const triggerRef = React.useRef<HTMLSpanElement | null>(null);
  const popoverRef = React.useRef<HTMLDivElement | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);

  const focusTrigger = React.useCallback((): void => {
    triggerRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, []);

  const updatePickerPosition = React.useCallback((): void => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1024;
    const top = Math.max(PICKER_EDGE_MARGIN_PX, Math.round(rect.bottom + 8));
    const maxLeft = Math.max(PICKER_EDGE_MARGIN_PX, viewportWidth - PICKER_WIDTH_PX - PICKER_EDGE_MARGIN_PX);
    const left = Math.max(PICKER_EDGE_MARGIN_PX, Math.min(Math.round(rect.left), maxLeft));
    setPickerPos({ top, left });
  }, []);

  React.useEffect(() => {
    if (!pickerOpen || isMobile) return;
    setSearchQuery('');
    setGatewayScope('all');
    updatePickerPosition();
    const frameId =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
        : 0;

    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setPickerOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPickerOpen(false);
      focusTrigger();
    };

    const handleViewportChange = (): void => updatePickerPosition();

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      if (frameId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [pickerOpen, isMobile, setPickerOpen, updatePickerPosition, focusTrigger]);

  const effectiveOriginalDefault = originalIsDefault ?? isDefault;
  const statusBadge = isOffline ? (
    <Badge size="status" variant="destructive">
      {t('bot.statusOffline')}
    </Badge>
  ) : isDirty ? (
    <Badge size="status" variant="secondary">
      {t('bot.statusDraft')}
    </Badge>
  ) : isDefault ? (
    <Badge size="status" variant="info">
      {t('bot.defaultBadge')}
    </Badge>
  ) : null;

  const portraitSize = isMobile ? 72 : 80;
  const portraitHtml = renderBotAvatar(botId, displayName, avatar, portraitSize, 'circle');
  const stackedPeers = React.useMemo(
    () => rosterItems.filter((item) => item.key !== activeRosterKey).slice(0, 3),
    [rosterItems, activeRosterKey],
  );

  return (
    <div className="flux-bot-profile" data-testid="bot-profile-header">
      <button
        type="button"
        className="flux-bot-portrait"
        data-testid="bot-avatar-trigger"
        disabled={disabled || isOffline}
        aria-label={t('bot.changeAvatar')}
        title={t('bot.changeAvatar')}
        onClick={onOpenAvatar}
      >
        <span
          aria-hidden="true"
          className="flux-bot-face"
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{ __html: portraitHtml }}
        />
        {!isOffline ? (
          <span className="flux-bot-portrait-cam" aria-hidden="true">
            <Camera size={14} />
          </span>
        ) : null}
      </button>

      <div className="flux-bot-identity">
        <div className="flux-bot-name" data-settings-anchor={!isMobile ? 'bot-name' : undefined}>
          {!isMobile && editingName && onDisplayNameChange ? (
            <div className="inline-flex min-w-0 items-center gap-1" data-testid="bot-name-inline-editor">
              <Input
                ref={nameInputRef}
                id="bot-display-name"
                type="text"
                size="sm"
                density="desktop"
                disabled={disabled}
                value={draftDisplayName ?? displayName}
                placeholder={t('bot.namePlaceholder')}
                aria-label={t('bot.nameLabel')}
                className="w-48 max-w-full"
                onChange={(event) => onDisplayNameChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitEditName();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelEditName();
                  }
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                density="desktop"
                data-testid="bot-name-save-btn"
                aria-label={t('common.confirm')}
                title={t('common.confirm')}
                disabled={disabled}
                onClick={commitEditName}
              >
                <Check size={14} aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                density="desktop"
                data-testid="bot-name-cancel-btn"
                aria-label={t('common.cancel')}
                title={t('common.cancel')}
                disabled={disabled}
                onClick={cancelEditName}
              >
                <X size={14} aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <>
              <strong>{displayName || botId}</strong>
              {!isMobile && !isOffline && onDisplayNameChange ? (
                <span ref={nameEditBtnRef} className="inline-flex">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    density="desktop"
                    data-testid="bot-name-edit-btn"
                    aria-label={t('bot.nameLabel')}
                    title={t('bot.nameLabel')}
                    disabled={disabled}
                    onClick={startEditName}
                  >
                    <Pencil size={14} aria-hidden="true" />
                  </Button>
                </span>
              ) : null}
            </>
          )}
          {isDirty && effectiveOriginalDefault && !isOffline ? (
            <Badge variant="info" size="status">
              {t('bot.defaultBadge')}
            </Badge>
          ) : null}
          {statusBadge}
        </div>
        <div className="flux-bot-source">
          {gatewayName ? (
            <>
              <Server size={14} aria-hidden="true" />
              <span>{gatewayName}</span>
              <span className="flux-bot-source-sep">·</span>
            </>
          ) : null}
          <span
            className="inline-flex items-center gap-1"
            data-settings-anchor={!isMobile ? 'bot-id' : undefined}
          >
            <span className="flux-bot-mono" data-bot-id-value="true">
              @{botId}
            </span>
            {!isMobile && onCopyId ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                density="desktop"
                data-bot-copy-id="true"
                aria-label={t('bot.copyId')}
                title={t('bot.copyId')}
                onClick={onCopyId}
              >
                <Copy size={13} aria-hidden="true" />
              </Button>
            ) : null}
          </span>
          {!isMobile && !isOffline && onDefaultChange ? (
            <>
              <span className="flux-bot-source-sep">·</span>
              <span
                className="flux-bot-header-default"
                data-settings-anchor="bot-default"
                title={t('bot.setDefaultHint')}
              >
                <Switch
                  id="bot-set-default"
                  density="desktop"
                  checked={isDefault}
                  disabled={disabled}
                  aria-label={t('bot.setDefault')}
                  data-bot-default-switch="true"
                  onCheckedChange={onDefaultChange}
                />
                <button
                  type="button"
                  className="flux-bot-header-default-label"
                  disabled={disabled}
                  onClick={() => onDefaultChange(!isDefault)}
                >
                  {t('bot.setDefault')}
                </button>
              </span>
            </>
          ) : null}
        </div>
      </div>

      {!isMobile ? (
        <div className="flex shrink-0 items-center gap-2">
          {rosterItems.length > 0 && onSelectRosterBot ? (
            <span ref={triggerRef} className="inline-flex">
              <Button
                type="button"
                variant="outline"
                size="action"
                density="desktop"
                data-testid="bot-switch-trigger"
                aria-expanded={pickerOpen}
                aria-haspopup="dialog"
                onClick={() => setPickerOpen(!pickerOpen)}
              >
                {stackedPeers.length > 0 ? (
                  <span className="flux-bot-stacked-faces" aria-hidden="true">
                    {stackedPeers.map((peer) => (
                      <span
                        key={peer.key}
                        className="flux-bot-face"
                        // eslint-disable-next-line react/no-danger
                        dangerouslySetInnerHTML={{
                          __html: renderBotAvatar(peer.id, peer.displayName, peer.avatar, 20, 'circle'),
                        }}
                      />
                    ))}
                  </span>
                ) : null}
                <span>{t('bot.switchBot')}</span>
                <ArrowLeftRight size={14} aria-hidden="true" />
              </Button>
            </span>
          ) : null}

          {onCreateBot ? (
            <Button
              type="button"
              variant="outline"
              size="action"
              density="desktop"
              data-testid="bot-create"
              disabled={disabled}
              onClick={onCreateBot}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{t('flow.newBot')}</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {!isMobile && pickerOpen && onSelectRosterBot ? (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={t('bot.switchBot')}
          data-bot-switcher-popover="true"
          data-testid="bot-switcher-popover"
          className="flux-bot-picker z-menu"
          style={
            {
              top: `${pickerPos.top}px`,
              left: `${pickerPos.left}px`,
              '--bot-picker-top': `${pickerPos.top}px`,
            } as React.CSSProperties
          }
        >
          <BotRosterList
            density="desktop"
            items={rosterItems}
            gateways={rosterGateways}
            activeKey={activeRosterKey}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            gatewayScope={gatewayScope}
            onGatewayScopeChange={setGatewayScope}
            searchInputRef={searchInputRef}
            onClose={() => {
              setPickerOpen(false);
              focusTrigger();
            }}
            onSelect={(item) => {
              setPickerOpen(false);
              onSelectRosterBot(item);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
