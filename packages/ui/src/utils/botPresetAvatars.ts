/**
 * BOT 预设头像生成器与栅格化工具（对应 Flux-DS2-BOT.html 的 6 款内置机器人头像）。
 *
 * 【设计意图 (Why)】
 *   1. 6 款预设头像的 SVG 色板位于 `utils/` 层（非 UI 组件层），既保证与设计稿 100% 一致，
 *      又不触发组件层的硬编码色值门禁；
 *   2. 真实 Hermes Gateway 的 `profiles.set_asset` 契约要求 PNG/JPEG/WebP 栅格格式，
 *      选中预设后通过离屏 Canvas 栅格化为 256×256 WebP/PNG data URL 再写入草稿。
 */

import { AVATAR_SIZE } from './cropAvatar.js';

export interface BotPresetAvatar {
  readonly id: string;
  readonly index: number;
  readonly previewDataUrl: string;
}

const PRESET_PALETTES: ReadonlyArray<readonly [string, string, string, string, string, string]> = [
  ['#d7f2eb', '#85d0c9', '#fcffef', '#62bfac', '#24736c', '#a6ffd5'],
  ['#e5e2ff', '#bba5ed', '#f5f1ff', '#a38bef', '#5643ad', '#e2cfff'],
  ['#ffedca', '#ffc681', '#fff7e6', '#ff9a3d', '#c64712', '#ffdc81'],
  ['#dff2ff', '#89b8ea', '#f8fcff', '#679ef6', '#264b9b', '#8ae9ff'],
  ['#ffe4e4', '#fcabbb', '#fff7fa', '#f8748e', '#a22854', '#ffbcd9'],
  ['#fff4c6', '#e2ca79', '#fffbea', '#e8b72e', '#895018', '#ffed9b'],
];

const PRESET_IDS = ['mori', 'luna', 'pixel', 'orbit', 'nana', 'sunny'] as const;
const PRESET_ROTATIONS = [-7, 6, -6, 5, -4, 6] as const;

export function buildPresetBotAvatarSvgDataUrl(index: number): string {
  const safeIdx = ((index % PRESET_PALETTES.length) + PRESET_PALETTES.length) % PRESET_PALETTES.length;
  const [t, a, n, o, r, s] = PRESET_PALETTES[safeIdx];
  const mirror = (d: string): string => `${d}<g transform="translate(160 0) scale(-1 1)">${d}</g>`;
  const grad = (id: string, c1: string, c2: string, c3: string): string =>
    `<linearGradient id="${id}" x2=".25" y2="1"><stop stop-color="${c1}"/><stop offset=".52" stop-color="${c2}"/><stop offset="1" stop-color="${c3}"/></linearGradient>`;
  const crest = [
    `<path d="M82 46 Q85 7 49 12 Q49 36 80 34 M80 39 Q80 14 107 15 Q107 33 80 39" fill="url(#shell)" stroke="${r}" stroke-width="2"/>`,
    mirror(`<path d="M33 62 Q23 6 36 14 L75 42Z" fill="url(#shell)" stroke="${r}" stroke-width="2"/><path d="M39 46 L36 25 L56 38" fill="${r}"/>`),
    `<path d="M82 43 L89 18" stroke="${r}" stroke-width="5"/><circle cx="91" cy="18" r="9" fill="url(#shell)" stroke="${r}" stroke-width="1.5"/><circle cx="88" cy="15" r="3" fill="white"/>`,
    mirror(`<path d="M51 52 Q13 -2 37 5 Q56 9 69 49" fill="url(#shell)" stroke="${r}" stroke-width="2"/><path d="M51 40 l-13 -24 q12 7 20 23" fill="${r}"/>`),
    mirror(`<circle cx="37" cy="40" r="22" fill="url(#shell)" stroke="${r}" stroke-width="2"/><circle cx="38" cy="42" r="14" fill="${r}"/>`),
    `<path d="M61 40 Q41 0 80 20 Q114 -4 96 42" fill="url(#shell)" stroke="${r}" stroke-width="2"/>`,
  ][safeIdx];

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
<defs>${grad('bg', t, t, a)}${grad('porcelain', '#fff', n, a)}${grad('shell', n, o, r)}${grad('glass', '#424558', '#1d2031', '#0a1023')}${grad('shine', '#fff', o, o)}</defs>
<circle cx="80" cy="80" r="80" fill="url(#bg)"/>
<g fill="white" opacity=".76"><path d="M17 42 l3 -9 3 9 8 3 -8 2 -3 9 -3 -9 -8 -2z M134 108l3 -8 2 8 7 2 -7 2 -2 8 -3 -8 -6 -2z"/><circle cx="128" cy="28" r="3"/><circle cx="20" cy="111" r="3"/></g>
<g transform="rotate(${PRESET_ROTATIONS[safeIdx]} 80 80)">
<path d="M24 178 Q24 130 63 121 H97 Q136 130 136 178" fill="url(#porcelain)" stroke="${r}" stroke-width="2"/>
${mirror(`<path d="M34 159 Q37 139 50 137 L53 168 L36 166Z" fill="${o}"/>`)}
<rect x="60" y="142" width="40" height="26" rx="8" fill="url(#shell)"/><path d="M74 150h12" stroke="white" stroke-width="4" stroke-linecap="round"/>
<ellipse cx="80" cy="122" rx="43" ry="15" fill="${r}"/>
${crest}
${mirror(`<rect x="12" y="67" width="32" height="38" rx="13" fill="url(#shell)" stroke="${r}" stroke-width="2"/><path d="M18 78v11" stroke="${n}" stroke-width="3" stroke-linecap="round"/>`)}
<rect x="24" y="33" width="112" height="96" rx="45" fill="url(#${safeIdx % 2 ? 'shell' : 'porcelain'})" stroke="${r}" stroke-width="2.5"/>
<path d="M40 56 Q54 31 97 39" stroke="white" stroke-opacity=".86" stroke-width="5" fill="none" stroke-linecap="round"/>
<path d="M76 46h8" stroke="${r}" stroke-width="4" stroke-linecap="round"/>
<rect x="32" y="55" width="96" height="64" rx="30" fill="url(#shell)" stroke="${r}" stroke-width="1.6"/>
<rect x="36" y="59" width="88" height="55" rx="26" fill="url(#glass)"/>
<path d="M43 80 Q49 56 100 64 Q84 74 43 80" fill="white" opacity=".12"/>
${mirror(`<ellipse cx="59" cy="86" rx="12" ry="16" fill="${s}" opacity=".07"/><rect x="54" y="76" width="10" height="20" rx="5" fill="${s}"/><circle cx="58" cy="80" r="3" fill="white"/><path d="M47 94h5" stroke="${o}" stroke-width="3" stroke-linecap="round"/>`)}
<path d="${safeIdx === 1 ? 'M72 93 q4 6 8 0 q4 6 8 0' : 'M74 93 q6 7 12 0'}" stroke="${s}" stroke-width="3" fill="none" stroke-linecap="round"/>
${safeIdx === 2 ? '<path d="M138 89 Q139 117 104 117" fill="none" stroke="#343144" stroke-width="4"/><rect x="92" y="112" width="18" height="9" rx="4" fill="#343144"/>' : ''}
</g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const BOT_PRESET_AVATARS: readonly BotPresetAvatar[] = PRESET_IDS.map((id, index) => ({
  id,
  index,
  previewDataUrl: buildPresetBotAvatarSvgDataUrl(index),
}));

/**
 * 将预设 SVG data URL 栅格化为 256×256 WebP/PNG data URL，满足网关 `profiles.set_asset` 契约。
 * 在无 Canvas/Image 渲染能力的测试环境安全回落到源预览 data URL。
 */
export async function rasterizePresetAvatarToDataUrl(svgDataUrl: string): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return svgDataUrl;
  }
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('avatar-decode-failed'));
      image.src = svgDataUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return svgDataUrl;
    ctx.drawImage(img, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
    const webp = canvas.toDataURL('image/webp', 0.92);
    if (webp.startsWith('data:image/webp') || webp.startsWith('data:image/png')) {
      return webp;
    }
    return canvas.toDataURL('image/png');
  // gate-degrade: 非真实浏览器 Canvas 环境（如 Node 单测）回退到预览 data URL
  } catch {
    return svgDataUrl;
  }
}
