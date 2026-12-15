/**
 * Bot / Agent 头像渲染（唯一实现）。
 *
 * 设计意图 (Why)：头像资产来自网关（Base64 Data URL / HTTP URL / 本地文件 URL），
 *   渲染规则必须只有一处，否则微轨、会话行、群聊拼图、任务弹窗会各自漂移出不同兜底。
 * 防范的历史坑 (Pitfall)：该函数一度寄生在 LeftRail 模板文件里，模板迁 React 后变成"模板文件只为导出它而活着"的僵尸。
 * 约束与规则 (Rules)：优先真实 <img>；无资产时回退「按名字哈希选语义色相做 135° 渐变 + 首字母」，
 *   颜色只走 token（--primary/--success/--warning 与 --primary-foreground），不写死任何色值。
 */

// gate-theme-allow: 适配全皮肤主题色彩，消除与暗黑界面的冲突
import { escapeHtml } from './html.js';
import { resolveAvatarSizeAttributes, resolveAvatarSizeCss } from './avatarSize.js';

export { escapeHtml };

/** 默认头像的 SVG 视口边长：字号、半宽都按它折算，随外层尺寸等比缩放。 */
const BOT_AVATAR_VIEWBOX = 36;
/** 首字母字号占视口边长的比例（36 → 15），保证小头像里也清晰可读。 */
const BOT_AVATAR_LETTER_RATIO = 0.42;

/**
 * 默认头像的首字母：取 `displayName || name` 的第一个 Unicode 码位。
 *
 * 【约束与规则】按码位切分（`Array.from`）而不是 `charAt`，否则 emoji/生僻字会被劈成半个代理对；
 *   英文转大写后仍只保留一个码位（'ß'.toUpperCase() 是 'SS'，必须再截断）；中文原样；
 *   空名回退 'A'，保证 SVG 里永远有一个可读字符。
 */
function resolveAvatarInitial(displayName?: string, name?: string): string {
  const raw = (displayName || name || '').trim();
  const first = Array.from(raw)[0];
  if (!first) return 'A';
  return Array.from(first.toUpperCase())[0] || 'A';
}

/**
 * 群聊拼图头像：2 人错位双格、3-4 人 2x2 网格。
 *
 * 设计意图 (Why)：群聊没有单一身份，多人头像拼贴是它唯一可辨识的视觉签名；
 *   成员头像优先取真实资产，缺失时复用 renderBotAvatar 的「语义色渐变 + 首字母」兜底，
 *   与单 Bot 头像 100% 同源，彻底消除旧几何图腾与跨网关同名 Profile 串用。
 * 约束与规则 (Rules)：
 *   1. 最多展示 4 个成员；0 成员时给固定占位，不得渲染空容器；
 *   2. 多网关下按 gatewayId 严格隔离，未传 gatewayId 且多个网关存在同名 Profile 时不得歧义串用。
 */
export function renderGroupCollageAvatar(
  members: string[],
  profiles?: Array<{ name: string; avatar?: string; displayName?: string; gatewayId?: string }>,
  size = 28,
  gatewayId?: string,
): string {
  type CollageProfileEntry = { name: string; avatar?: string; displayName?: string; gatewayId?: string };
  const scopedProfMap = new Map<string, CollageProfileEntry>();
  const unscopedProfMap = new Map<string, CollageProfileEntry>();
  const candidatesByKey = new Map<string, CollageProfileEntry[]>();
  const distinctGateways = new Set<string>();

  if (profiles) {
    for (const p of profiles) {
      const entry: CollageProfileEntry = {
        name: p.name,
        avatar: p.avatar,
        displayName: p.displayName,
        gatewayId: p.gatewayId,
      };
      const lowerName = p.name.toLowerCase();
      const lowerDisplay = p.displayName?.toLowerCase();
      if (p.gatewayId) {
        const lowerGw = p.gatewayId.toLowerCase();
        distinctGateways.add(lowerGw);
        scopedProfMap.set(`${lowerGw}:${lowerName}`, entry);
        if (lowerDisplay) scopedProfMap.set(`${lowerGw}:${lowerDisplay}`, entry);
      } else {
        if (!unscopedProfMap.has(lowerName)) unscopedProfMap.set(lowerName, entry);
        if (lowerDisplay && !unscopedProfMap.has(lowerDisplay)) unscopedProfMap.set(lowerDisplay, entry);
      }
      const listByName = candidatesByKey.get(lowerName) ?? [];
      listByName.push(entry);
      candidatesByKey.set(lowerName, listByName);
      if (lowerDisplay && lowerDisplay !== lowerName) {
        const listByDisplay = candidatesByKey.get(lowerDisplay) ?? [];
        listByDisplay.push(entry);
        candidatesByKey.set(lowerDisplay, listByDisplay);
      }
    }
  }

  const cleanMembers = (members || []).slice(0, 4);
  const count = cleanMembers.length;

  if (count === 0) {
    return `<span style="width: ${size}px; height: ${size}px; border-radius: var(--radius-card, 6px); background: var(--card); border: 1px solid var(--border-subtle); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--primary);"><svg viewBox="0 0 24 24" width="60%" height="60%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>`;
  }

  const normalizedRoomGw = gatewayId ? gatewayId.toLowerCase() : '';
  const hasMultipleGateways = distinctGateways.size > 1;
  const cellHtmls = cleanMembers.map((member) => {
    const rawMember = member.trim();
    const lower = rawMember.toLowerCase();
    let matched: CollageProfileEntry | undefined = scopedProfMap.get(lower);

    if (!matched) {
      if (normalizedRoomGw) {
        matched =
          scopedProfMap.get(`${normalizedRoomGw}:${lower}`) ||
          (!hasMultipleGateways ? unscopedProfMap.get(lower) : undefined);
      } else {
        const candidates = candidatesByKey.get(lower) ?? [];
        if (candidates.length === 1) {
          matched = candidates[0];
        } else if (candidates.length > 1) {
          const uniqueAvatars = new Set(candidates.map((c) => c.avatar || ''));
          if (uniqueAvatars.size === 1) {
            matched = candidates[0];
          }
        }
      }
    }

    if (matched?.avatar) {
      return `<img src="${escapeHtml(matched.avatar)}" style="width: 100%; height: 100%; object-fit: cover; display: block;" alt="${escapeHtml(matched.displayName || member)}" />`;
    }

    const colonIdx = rawMember.indexOf(':');
    const bareName = colonIdx > 0 ? rawMember.slice(colonIdx + 1) : rawMember;
    return renderBotAvatar(
      matched?.name || bareName,
      matched?.displayName,
      undefined,
      '100%',
      'rounded',
    );
  });

  if (count === 2) {
    const subSize = Math.round(size * 0.68);
    return `
      <div style="width: ${size}px; height: ${size}px; position: relative; flex-shrink: 0; box-sizing: border-box;">
        <div style="position: absolute; top: 0; left: 0; width: ${subSize}px; height: ${subSize}px; border-radius: 6px; overflow: hidden; border: 1.5px solid var(--sidebar); z-index: 1; box-sizing: border-box; background: var(--panel);">
          ${cellHtmls[0]}
        </div>
        <div style="position: absolute; bottom: 0; right: 0; width: ${subSize}px; height: ${subSize}px; border-radius: 6px; overflow: hidden; border: 1.5px solid var(--sidebar); z-index: 2; box-sizing: border-box; background: var(--panel);">
          ${cellHtmls[1]}
        </div>
      </div>
    `;
  }

  return `
    <div style="width: ${size}px; height: ${size}px; border-radius: 6px; background: var(--panel); border: 1px solid var(--border-subtle); display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 1px; padding: 1.5px; overflow: hidden; box-sizing: border-box; flex-shrink: 0;">
      ${cellHtmls.map((cell) => `<div style="width: 100%; height: 100%; overflow: hidden; border-radius: 2px;">${cell}</div>`).join('')}
    </div>
  `;
}

/**
 * Bot 头像渲染（唯一实现）：真实资产优先，缺失时回退「语义色渐变 + 首字母」。
 *
 * 【设计意图】微轨、抽屉行、标题栏、群聊拼图、任务弹窗共用同一资产管线，
 *   真实 `<img>`（Base64 / HTTP / file URL）优先；无资产时按「名字哈希 → 语义色相」
 *   生成 135° 线性渐变底并叠一个首字母，保证同一 Bot 每次渲染一致、不同 Bot 可区分，
 *   且深浅主题下颜色都由 token 自动换肤。
 * 【防范的历史坑】旧实现用「形状 × 色调」二维哈希画几何图腾外加两颗黑瞳孔：
 *   形状档位实际只落在少数几个 rect 分支（多个 Bot 渲染成同一块方块），
 *   瞳孔又是写死色值，暗色主题下像一块脏斑。现在只保留一种可读性更高的表达。
 * 【约束与规则】
 *   1. 色相只取语义槽 `--primary` / `--success` / `--warning`，前景取 `--primary-foreground`，
 *      禁止硬编码任何色值；
 *   2. 尺寸形参接受 `number | string`（微轨站点卡是 clamp 动态量），解析与白名单
 *      统一收敛到 utils/avatarSize.ts（纯函数，可被单测与变异测试直接命中）；
 *   3. shape 默认 'rounded'（rx=8 圆角方形）；在场指示器的 56px 正圆传 'circle'；
 *   4. 渐变 id 由名字哈希派生：同页不同 Bot 不共享 id；同名 Bot 的渐变定义完全相同，
 *      重复出现时解析到哪一份都等价。首字母取 `displayName || name` 的第一个码位。
 */
export function renderBotAvatar(
  name: string,
  displayName?: string,
  avatarUrl?: string,
  size: number | string = 36,
  shape: 'rounded' | 'circle' = 'rounded',
): string {
  /* 尺寸既接受像素数字，也接受 CSS 长度表达式（如 var(--geo-station-avatar)）。
     设计意图(Why)：微轨站点卡随视口 clamp 动态缩放，头像必须跟着卡走；
       若只收数字，调用方只能靠 JS 量宽或写死像素，动态量就彻底断链。
     约束与规则(Rules)：解析与白名单全部收敛到 utils/avatarSize.ts（纯函数，可被单测与变异测试
       直接命中）；数字一律补 px，字符串只放行 var()/带单位数值，非法值回退 36px 并 console.warn。
       数字形态继续下发 width/height 属性（既有调用点以属性为契约），字符串形态只走 style。 */
  const cssSize = resolveAvatarSizeCss(size);
  const dimAttrs = resolveAvatarSizeAttributes(size);
  const radiusPx = shape === 'circle' ? '50%' : '8px';
  if (avatarUrl) {
    return `<img src="${escapeHtml(avatarUrl)}" style="
      width: ${cssSize};
      height: ${cssSize};
      border-radius: ${radiusPx};
      object-fit: cover;
      flex-shrink: 0;
      border: 1px solid color-mix(in srgb, var(--foreground) 10%, transparent);
      display: block;
    " alt="${escapeHtml(displayName || name)}" />`;
  }

  // 名字决定色相与渐变 id：同一 Bot 永远同色，不同 Bot 的 <linearGradient> 互不串用。
  const cleanName = (name || 'agent').toLowerCase().trim();
  let hash = 0;
  for (const ch of cleanName) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  }
  const tones = ['--primary', '--success', '--warning'] as const;
  const pickedTone = tones[hash % tones.length];
  const gradientId = `bot-avatar-grad-${hash.toString(36)}`;

  // viewBox 固定 36：字号按边长 0.42 折算（36 → 15），随 SVG 等比缩放，无需解析 cssSize。
  const half = BOT_AVATAR_VIEWBOX / 2;
  const letterFontSize = Math.round(BOT_AVATAR_VIEWBOX * BOT_AVATAR_LETTER_RATIO);
  const initial = resolveAvatarInitial(displayName, name);

  const body = shape === 'circle'
    ? `<circle cx="${half}" cy="${half}" r="${half}" fill="url(#${gradientId})" />`
    : `<rect width="${BOT_AVATAR_VIEWBOX}" height="${BOT_AVATAR_VIEWBOX}" rx="8" fill="url(#${gradientId})" />`;

  return `
    <svg${dimAttrs} viewBox="0 0 ${BOT_AVATAR_VIEWBOX} ${BOT_AVATAR_VIEWBOX}" fill="none" style="width: ${cssSize}; height: ${cssSize}; flex-shrink: 0; display: block;">
      <defs>
        <linearGradient id="${gradientId}" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="var(${pickedTone})" stop-opacity="1" />
          <stop offset="1" stop-color="var(${pickedTone})" stop-opacity="0.62" />
        </linearGradient>
      </defs>
      ${body}
      <text x="${half}" y="${half}" fill="var(--primary-foreground)" font-size="${letterFontSize}" font-weight="600" text-anchor="middle" dominant-baseline="central" style="font-family: var(--font-sans);">${escapeHtml(initial)}</text>
    </svg>
  `;
}
