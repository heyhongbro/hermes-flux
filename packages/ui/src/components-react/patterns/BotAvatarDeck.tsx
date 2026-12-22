import * as React from 'react';
import { Server } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Badge } from '../primitives/Badge.js';

export interface BotAvatarDeckItem {
  readonly key: string;
  readonly id: string;
  readonly name: string;
  readonly avatar?: string;
  readonly gatewayName: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly hasDraft?: boolean;
  readonly isOffline?: boolean;
}

export interface BotAvatarDeckProps {
  readonly items: readonly BotAvatarDeckItem[];
  readonly activeKey: string;
  readonly activeDisplayName?: string;
  readonly activeDescription?: string;
  readonly activeIsDefault?: boolean;
  readonly activeIsDirty?: boolean;
  readonly activeOriginalIsDefault?: boolean;
  readonly activeIsOffline?: boolean;
  readonly onSelect: (item: BotAvatarDeckItem) => void;
}

/**
 * 移动端可滑动/点按的圆形 BOT 头像轨道 + 居中身份信息与指示点（100% 对齐 Flux-DS2-BOT.html）。
 */
export function BotAvatarDeck({
  items,
  activeKey,
  activeDisplayName,
  activeDescription,
  activeIsDefault,
  activeIsDirty,
  activeOriginalIsDefault,
  activeIsOffline,
  onSelect,
}: BotAvatarDeckProps): React.ReactElement | null {
  const dragStartRef = React.useRef<{ x: number; y: number } | null>(null);
  const didSwipeRef = React.useRef(false);
  const railRef = React.useRef<HTMLDivElement | null>(null);

  const count = items.length;
  const activeIdx = Math.max(0, items.findIndex((item) => item.key === activeKey));
  const current = items[activeIdx];

  React.useEffect(() => {
    const rail = railRef.current;
    if (!rail || typeof document === 'undefined' || typeof rail.contains !== 'function') return;
    if (rail.contains(document.activeElement)) {
      const activeBtn = rail.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      activeBtn?.focus({ preventScroll: true });
    }
  }, [activeKey]);

  if (!current) return null;

  const stepBy = (delta: number): void => {
    if (count <= 1) return;
    const nextItem = items[(activeIdx + delta + count) % count];
    if (nextItem) onSelect(nextItem);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragStartRef.current || count <= 1) return;
    const dx = event.clientX - dragStartRef.current.x;
    const dy = event.clientY - dragStartRef.current.y;
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
      didSwipeRef.current = true;
      if (railRef.current) {
        const clamped = Math.max(-56, Math.min(56, dx * 0.52));
        railRef.current.style.transform = `translateX(${clamped}px)`;
      }
    }
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragStartRef.current) return;
    const dx = event.clientX - dragStartRef.current.x;
    const dy = event.clientY - dragStartRef.current.y;
    dragStartRef.current = null;
    if (railRef.current) {
      railRef.current.style.transform = '';
    }
    if (event.type === 'pointerup' && event.pointerType === 'touch' && Math.abs(dx) < 9 && Math.abs(dy) < 9) {
      const targetEl = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-bot]') : null;
      const tappedKey = targetEl?.dataset.bot;
      const tapped = tappedKey ? items.find((item) => item.key === tappedKey) : undefined;
      if (tapped) {
        didSwipeRef.current = true;
        onSelect(tapped);
      }
    }
    if (event.type === 'pointerup' && count > 1 && Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      stepBy(dx < 0 ? 1 : -1);
    }
  };

  const displayName = (activeDisplayName ?? current.name) || current.id;
  const bio = activeDescription ?? current.description ?? '';
  const offline = activeIsOffline ?? Boolean(current.isOffline);
  const dirty = activeIsDirty ?? Boolean(current.hasDraft);
  const isDefault = activeIsDefault ?? Boolean(current.isDefault);
  const originalIsDefault = activeOriginalIsDefault ?? isDefault;

  const statusBadge = offline ? (
    <Badge size="status" variant="destructive">
      {t('bot.statusOffline')}
    </Badge>
  ) : dirty ? (
    <Badge size="status" variant="secondary">
      {t('bot.statusDraft')}
    </Badge>
  ) : isDefault ? (
    <Badge size="status" variant="info">
      {t('bot.defaultBadge')}
    </Badge>
  ) : null;

  return (
    <div className="flux-bot-hero" data-testid="mobile-bot-avatar-deck">
      <div
        className="flux-bot-deck m-no-swipe"
        data-gesture-ignore="pan-x"
        role="group"
        aria-label={t('bot.deckSwipeAria')}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            stepBy(event.key === 'ArrowLeft' ? -1 : 1);
          }
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary) return;
          didSwipeRef.current = false;
          dragStartRef.current = { x: event.clientX, y: event.clientY };
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          // gate-degrade: 测试或 WebView 拒绝捕获指针时继续降级响应 click/swipe
          } catch {}
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <div className="flux-bot-rail" ref={railRef}>
          {items.map((item, idx) => {
            let offset: number;
            if (count === 2) {
              offset = idx - activeIdx;
            } else {
              offset = (idx - activeIdx + count) % count;
              if (offset > count / 2) offset -= count;
            }
            const dist = Math.abs(offset);
            const ring = Math.min(3, dist);
            const avatarHtml = renderBotAvatar(item.id, item.name, item.avatar, '100%', 'circle');
            return (
              <button
                key={item.key}
                type="button"
                data-bot={item.key}
                data-bot-orb={item.id}
                className={`flux-bot-orb r${ring}`}
                aria-hidden={dist > 1 ? true : undefined}
                tabIndex={dist > 1 ? -1 : 0}
                aria-pressed={dist === 0}
                aria-label={item.gatewayName ? `${item.name} · ${item.gatewayName}` : item.name}
                style={{ '--step': Math.sign(offset) } as React.CSSProperties}
                onClick={(event) => {
                  if (!event.detail || !didSwipeRef.current) {
                    onSelect(item);
                  }
                }}
              >
                <span
                  aria-hidden="true"
                  className="flux-bot-face size-full"
                  // eslint-disable-next-line react/no-danger
                  dangerouslySetInnerHTML={{ __html: avatarHtml }}
                />
              </button>
            );
          })}
        </div>
      </div>

      <div className="flux-bot-identity" aria-live="polite">
        <div className="flux-bot-name">
          <strong>{displayName}</strong>
          {dirty && originalIsDefault && !offline ? (
            <Badge variant="info" size="status">
              {t('bot.defaultBadge')}
            </Badge>
          ) : null}
          {statusBadge}
        </div>
        <div className="flux-bot-source">
          {current.gatewayName ? (
            <>
              <Server size={14} aria-hidden="true" />
              {current.gatewayName}
              <span>·</span>
            </>
          ) : null}
          @{current.id}
        </div>
      </div>

      {bio ? <div className="flux-bot-bio">{bio}</div> : null}

      {count > 1 ? (
        <div className="flux-bot-position" aria-hidden="true">
          {items.map((item) => (
            <i key={item.key} data-current={item.key === current.key ? 'true' : 'false'} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
