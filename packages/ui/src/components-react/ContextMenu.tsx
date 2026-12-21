import * as React from 'react';
import {
  Check,
  Copy,
  Download,
  Folder,
  FolderGit2,
  FolderPlus,
  MessageSquare,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { t } from '../i18n/index.js';

export interface ContextMenuFolderOption {
  id: string;
  name: string;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  targetType: 'session' | 'bot' | 'group' | 'folder' | 'rail';
  targetId: string;
  targetName: string;
  sessionId?: string;
  sessionTitle?: string;
  sessionProfile?: string;
  gatewayId?: string;
  isDone?: boolean;
  currentContainerId?: string | null;
  hasCwdProjectMatch?: boolean;
  projects?: ReadonlyArray<ContextMenuFolderOption>;
  folders?: ReadonlyArray<ContextMenuFolderOption>;
}

export interface ContextMenuViewProps {
  menu?: ContextMenuProps | null;
  onSelectAction?: (action: string) => void;
  onClose?: () => void;
}

interface ContextMenuItemSpec {
  action?: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  dividerAfter?: boolean;
  isActive?: boolean;
  isSectionLabel?: boolean;
}

const iconCls = 'ctx-item-icon';
const primaryIconCls = 'ctx-item-icon ctx-item-icon--primary';
const dangerIconCls = 'ctx-item-icon ctx-item-icon--danger';

function renderIcon(node: React.ReactNode): React.ReactNode {
  return node;
}

function buildFolderMenuItems(ctx: ContextMenuProps): ContextMenuItemSpec[] {
  const projects = ctx.projects || [];
  const folders = ctx.folders || [];
  const items: ContextMenuItemSpec[] = [
    { isSectionLabel: true, label: t('ctx.moveToFolder') },
    ...projects.map((proj) => {
      const containerId = proj.id.startsWith('prj:') ? proj.id : `prj:${proj.id}`;
      return {
        action: `move-folder:${containerId}`,
        label: proj.name,
        icon: renderIcon(<FolderGit2 size={14} className={iconCls} aria-hidden="true" />),
        isActive: ctx.currentContainerId === containerId,
      };
    }),
    ...folders.map((folder) => ({
      action: `move-folder:${folder.id}`,
      label: folder.name,
      icon: renderIcon(<Folder size={14} className={iconCls} aria-hidden="true" />),
      isActive: ctx.currentContainerId === folder.id,
    })),
  ];
  if (ctx.currentContainerId) {
    items.push({
      action: 'move-folder:__unassign__',
      label: t('ctx.removeFromFolder'),
      icon: renderIcon(<RotateCcw size={14} className={iconCls} aria-hidden="true" />),
    });
  }
  items.push({
    action: 'new-folder-and-move',
    label: t('ctx.newFolder'),
    icon: renderIcon(<FolderPlus size={14} className={iconCls} aria-hidden="true" />),
    dividerAfter: true,
  });
  return items;
}

function buildMenuItems(ctx: ContextMenuProps): ContextMenuItemSpec[] {
  if (ctx.targetType === 'rail') {
    return [
      {
        action: 'new-folder',
        label: t('ctx.newFolder'),
        icon: <FolderPlus size={14} className={iconCls} aria-hidden="true" />,
      },
    ];
  }

  if (ctx.targetType === 'folder') {
    return [
      {
        action: 'folder-new-chat',
        label: t('rail.newChatInContainer', { name: ctx.targetName }),
        icon: <Plus size={14} className={primaryIconCls} aria-hidden="true" />,
      },
      {
        action: 'folder-rename',
        label: t('ctx.renameFolder'),
        icon: <Pencil size={14} className={iconCls} aria-hidden="true" />,
        dividerAfter: true,
      },
      {
        action: 'folder-delete',
        label: t('ctx.deleteFolder'),
        icon: <Trash2 size={14} className={dangerIconCls} aria-hidden="true" />,
        danger: true,
      },
    ];
  }

  if (ctx.targetType === 'bot') {
    return [
      {
        action: 'bot-chat',
        label: t('ctx.botChat'),
        icon: <MessageSquare size={14} className={primaryIconCls} aria-hidden="true" />,
      },
      {
        action: 'copy-id',
        label: t('ctx.copyId'),
        icon: <Copy size={14} className={iconCls} aria-hidden="true" />,
        dividerAfter: true,
      },
      {
        action: 'bot-edit',
        label: t('ctx.botConfig'),
        icon: <Pencil size={14} className={iconCls} aria-hidden="true" />,
      },
    ];
  }

  const folderItems = buildFolderMenuItems(ctx);

  if (ctx.targetType === 'group') {
    return [
      {
        action: 'group-rename',
        label: t('ctx.rename'),
        icon: <Pencil size={14} className={iconCls} aria-hidden="true" />,
      },
      {
        action: 'copy-id',
        label: t('ctx.copyId'),
        icon: <Copy size={14} className={iconCls} aria-hidden="true" />,
        dividerAfter: true,
      },
      ...folderItems,
      ctx.isDone
        ? {
            action: 'restore-active',
            label: t('rail.restoreAction'),
            icon: <RotateCcw size={14} className={iconCls} aria-hidden="true" />,
          }
        : {
            action: 'mark-done',
            label: t('rail.markDoneAction'),
            icon: <Check size={14} className={iconCls} aria-hidden="true" />,
          },
      {
        action: 'disband-group',
        label: t('ctx.disbandGroup'),
        icon: <Trash2 size={14} className={dangerIconCls} aria-hidden="true" />,
        danger: true,
      },
    ];
  }

  return [
    {
      action: 'rename',
      label: t('ctx.rename'),
      icon: <Pencil size={14} className={iconCls} aria-hidden="true" />,
    },
    {
      action: 'copy-id',
      label: t('ctx.copySessionId'),
      icon: <Copy size={14} className={iconCls} aria-hidden="true" />,
    },
    {
      action: 'pin',
      label: t('ctx.pin'),
      icon: <Pin size={14} className={iconCls} aria-hidden="true" />,
    },
    {
      action: 'export',
      label: t('ctx.export'),
      icon: <Download size={14} className={iconCls} aria-hidden="true" />,
      dividerAfter: true,
    },
    ...folderItems,
    ctx.isDone
      ? {
          action: 'restore-active',
          label: t('rail.restoreAction'),
          icon: <RotateCcw size={14} className={iconCls} aria-hidden="true" />,
        }
      : {
          action: 'mark-done',
          label: t('rail.markDoneAction'),
          icon: <Check size={14} className={iconCls} aria-hidden="true" />,
        },
    {
      action: 'delete',
      label: t('ctx.delete'),
      icon: <Trash2 size={14} className={dangerIconCls} aria-hidden="true" />,
      danger: true,
    },
  ];
}

/**
 * Flux 2.0 React 右键上下文菜单（覆盖 session / bot / group / folder / rail 五类目标）。
 *
 * 【设计意图 (Why)】
 *   替代原字符串模板 `ContextMenu.ts`，将视口边界夹紧、首项自动聚焦与
 *   ArrowUp/ArrowDown/Home/End/Escape 键盘导航收拢到组件生命周期内，
 *   保留 `#session-context-menu` 与 `.ctx-item` / `data-action` 既有 DOM 契约。
 */
export function ContextMenu({
  menu,
  onSelectAction,
  onClose,
}: ContextMenuViewProps): React.ReactElement | null {
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!menu) return;
    const menuEl = menuRef.current;
    if (!menuEl) return;

    const win = typeof window !== 'undefined' ? window : undefined;
    if (win && typeof menuEl.getBoundingClientRect === 'function') {
      const rect = menuEl.getBoundingClientRect();
      const rawLeft = Number.parseFloat(menuEl.style.left || '');
      const rawTop = Number.parseFloat(menuEl.style.top || '');
      if (win.innerWidth > 0 && rect.width > 0 && Number.isFinite(rawLeft)) {
        const maxLeft = Math.max(8, win.innerWidth - rect.width - 8);
        menuEl.style.left = `${Math.round(Math.min(Math.max(8, rawLeft), maxLeft))}px`;
      }
      if (win.innerHeight > 0 && rect.height > 0 && Number.isFinite(rawTop)) {
        const maxTop = Math.max(8, win.innerHeight - rect.height - 8);
        menuEl.style.top = `${Math.round(Math.min(Math.max(8, rawTop), maxTop))}px`;
      }
    }

    if (typeof document !== 'undefined') {
      const items = Array.from(menuEl.querySelectorAll<HTMLElement>('.ctx-item'));
      if (items.length > 0 && !menuEl.contains(document.activeElement)) {
        items[0].focus({ preventScroll: true });
      }
    }
  }, [menu]);

  if (!menu) return null;

  const x = Number.isFinite(menu.x) ? Math.round(menu.x) : 0;
  const y = Number.isFinite(menu.y) ? Math.round(menu.y) : 0;
  const items = buildMenuItems(menu);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose?.();
      return;
    }
    const menuEl = menuRef.current;
    if (!menuEl || typeof document === 'undefined') return;
    const menuItems = Array.from(menuEl.querySelectorAll<HTMLElement>('.ctx-item'));
    if (menuItems.length === 0) return;
    const currentIndex = menuItems.indexOf(document.activeElement as HTMLElement);
    let nextIndex = -1;
    if (e.key === 'ArrowDown') {
      nextIndex = currentIndex >= 0 ? (currentIndex + 1) % menuItems.length : 0;
    } else if (e.key === 'ArrowUp') {
      nextIndex = currentIndex > 0 ? currentIndex - 1 : menuItems.length - 1;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = menuItems.length - 1;
    }
    if (nextIndex >= 0) {
      e.preventDefault();
      menuItems[nextIndex].focus({ preventScroll: true });
    }
  };

  return (
    <div
      ref={menuRef}
      id="session-context-menu"
      role="menu"
      data-flux-island=""
      className="flux-context-menu"
      style={{ position: 'fixed', left: `${x}px`, top: `${y}px`, zIndex: 2000 }}
      onKeyDown={handleKeyDown}
    >
      {items.map((item, idx) => {
        if (item.isSectionLabel) {
          return (
            <div key={`section-${idx}`} className="ctx-section-label">
              {item.label}
            </div>
          );
        }
        const cls = item.danger
          ? 'ctx-item ctx-danger-item'
          : item.isActive
            ? 'ctx-item ctx-item--active'
            : 'ctx-item';
        const action = item.action || '';
        return (
          <React.Fragment key={`item-${action}-${idx}`}>
            <button
              type="button"
              role="menuitem"
              className={cls}
              data-action={action}
              onClick={(e) => {
                e.stopPropagation();
                onSelectAction?.(action);
              }}
            >
              {item.icon}
              <span className="ctx-item-label">{item.label}</span>
              {item.isActive ? (
                <span className="ctx-item-check" aria-hidden="true">
                  ✓
                </span>
              ) : null}
            </button>
            {item.dividerAfter ? <div className="ctx-divider" role="separator" /> : null}
          </React.Fragment>
        );
      })}
    </div>
  );
}
