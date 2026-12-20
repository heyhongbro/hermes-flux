import { fluxAppearance } from '../tokens/flux.js';
/**
 * 极简克制 48px 思考深度推拉引擎（方案 A · 极细游标光针 + 38px 腕表级缩微星核）
 *
 * 【设计意图 (Why)】
 *   桌面端输入舱与移动端抽屉共用同一套物理弹簧、磁吸阻尼与
 *   Canvas 38px 纯几何 1→5 环缩微星核算法，彻底杜绝两套实现视觉与手感漂移。
 *   右侧 38px 缩微星核用 1→5 层 3D 陀螺细环表达从「关闭」到「最高」的能量层级，
 *   左侧 1.5px 极细游标丝线 + 1px 微刻痕 + 3×12px 垂直光针 + 极克制微米级浮尘提供直观推拉手感。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 纯 Node 单测无 `window`/`requestAnimationFrame`/`CanvasRenderingContext2D`，所有物理数学与档位归一化
 *      必须保持零 DOM 纯函数，挂载函数在缺 DOM 或 `getContext('2d') === null` 时安全降级；
 *   2. 弹窗收起或卸载必须通过 `dispose()` 取消 rAF 与指针监听，严禁隐藏态后台空转烧 CPU；
 *   3. `prefers-reduced-motion: reduce` 下只绘静态单帧，不做连续旋转。
 *
 * 【约束与规则 (Rules)】
 *   - 网关目录决定可选档位，动画使用独立的五个色谱锚点。
 *   - off 归一到 none，未知值回退 default。
 *   - 全程严格 TypeScript 类型，禁止类型逃逸与空错误吞没。
 */

import { t, type I18nKey } from '../i18n/index.js';

const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningScrubLevel = 'none' | 'default' | typeof EFFORTS[number];
const FALLBACK_LEVELS: readonly ReasoningScrubLevel[] = ['none', 'default', 'low', 'medium', 'high', 'max'];

/** 默认用于清除覆盖，关闭由 can_disable_reasoning 单独约束。 */
export function reasoningLevelsForModel(efforts?: readonly string[]): readonly ReasoningScrubLevel[] {
  if (!efforts) return FALLBACK_LEVELS;
  const available = new Set(efforts.map(normalizeReasoningScrubLevel));
  return ['none', 'default', ...EFFORTS.filter(level => available.has(level))];
}

const LEVEL_LABEL_KEY: Readonly<Record<ReasoningScrubLevel, I18nKey>> = {
  none: 'dock.reasoningNone',
  default: 'dock.reasoningDefault',
  minimal: 'dock.reasoningMinimal',
  low: 'dock.reasoningLow',
  medium: 'dock.reasoningMedium',
  xhigh: 'dock.reasoningXHigh',
  high: 'dock.reasoningHigh',
  max: 'dock.reasoningMax',
};

export function reasoningScrubLabel(level: ReasoningScrubLevel): string {
  return t(LEVEL_LABEL_KEY[level]);
}

export type RgbTriple = readonly [number, number, number];

export interface ReasoningStopSpec {
  readonly level: ReasoningScrubLevel;
  readonly index: number;
  readonly rgbDark: RgbTriple;
  readonly rgbDarkSecondary: RgbTriple;
  readonly rgbLight: RgbTriple;
  readonly rgbLightSecondary: RgbTriple;
  readonly rings: number;
  readonly amp: number;
  readonly rotSpeed: number;
  readonly motes: number;
  readonly mist: number;
}

/**
 * 五档低饱和建筑级色阶与几何动力学真值表。
 * 低档静默单环无动效，高档逐级展开为 2→5 层精密 3D 陀螺细环与温润香槟铂金。
 */
export const REASONING_SCRUB_STOPS: readonly ReasoningStopSpec[] = Object.freeze([
  {
    level: 'none',
    index: 0,
    rgbDark: [130, 138, 152],
    rgbDarkSecondary: [96, 104, 118],
    rgbLight: [120, 128, 142],
    rgbLightSecondary: [90, 98, 112],
    rings: 1,
    amp: 0,
    rotSpeed: 0,
    motes: 0,
    mist: 0,
  },
  {
    level: 'default',
    index: 1,
    rgbDark: [204, 212, 224],
    rgbDarkSecondary: [148, 160, 178],
    rgbLight: [71, 85, 105],
    rgbLightSecondary: [100, 116, 139],
    rings: 2,
    amp: 0.85,
    rotSpeed: 1.2,
    motes: 6,
    mist: 0.16,
  },
  {
    level: 'low',
    index: 2,
    rgbDark: [125, 211, 252],
    rgbDarkSecondary: [96, 165, 250],
    rgbLight: [2, 132, 199],
    rgbLightSecondary: [37, 99, 235],
    rings: 3,
    amp: 1.55,
    rotSpeed: 2.6,
    motes: 12,
    mist: 0.32,
  },
  {
    level: 'high',
    index: 3,
    rgbDark: [165, 180, 252],
    rgbDarkSecondary: [139, 146, 246],
    rgbLight: [79, 70, 229],
    rgbLightSecondary: [99, 102, 241],
    rings: 4,
    amp: 2.35,
    rotSpeed: 5.2,
    motes: 20,
    mist: 0.48,
  },
  {
    level: 'max',
    index: 4,
    rgbDark: [243, 208, 138],
    rgbDarkSecondary: [217, 169, 98],
    rgbLight: [180, 104, 22],
    rgbLightSecondary: [217, 119, 6],
    rings: 5,
    amp: 3.15,
    rotSpeed: 9.0,
    motes: 30,
    mist: 0.65,
  },
]);

export type AuroraSpectrumQuad = readonly [RgbTriple, RgbTriple, RgbTriple, RgbTriple];

export const AURORA_HALO_SPECTRUM_DARK: readonly AuroraSpectrumQuad[] = Object.freeze([
  [
    [130, 138, 152],
    [110, 118, 132],
    [148, 156, 170],
    [120, 128, 140],
  ],
  [
    [156, 184, 228],
    [122, 156, 214],
    [192, 214, 244],
    [134, 164, 210],
  ],
  [
    [56, 189, 248],
    [34, 211, 238],
    [96, 165, 250],
    [165, 243, 252],
  ],
  [
    [59, 130, 246],
    [168, 85, 247],
    [244, 114, 182],
    [56, 189, 248],
  ],
  [
    [56, 189, 248],
    [192, 132, 252],
    [251, 113, 133],
    [253, 210, 120],
  ],
]);

export const AURORA_HALO_SPECTRUM_LIGHT: readonly AuroraSpectrumQuad[] = Object.freeze([
  [
    [148, 156, 170],
    [126, 134, 148],
    [165, 174, 188],
    [138, 146, 160],
  ],
  [
    [90, 108, 135],
    [125, 145, 175],
    [162, 180, 208],
    [78, 96, 124],
  ],
  [
    [2, 132, 199],
    [6, 182, 212],
    [37, 99, 235],
    [56, 189, 248],
  ],
  [
    [37, 99, 235],
    [124, 58, 237],
    [219, 39, 119],
    [14, 165, 233],
  ],
  [
    [14, 165, 233],
    [147, 51, 234],
    [225, 29, 72],
    [217, 119, 6],
  ],
]);

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(c0: RgbTriple, c1: RgbTriple, t: number): RgbTriple {
  return [
    Math.round(lerpNum(c0[0], c1[0], t)),
    Math.round(lerpNum(c0[1], c1[1], t)),
    Math.round(lerpNum(c0[2], c1[2], t)),
  ];
}

/** 按连续档位采样 Apple Intelligence 极光棱镜环四色光谱。 */
export function sampleAuroraHaloSpectrum(levelIndex: number, isDark: boolean): AuroraSpectrumQuad {
  const clamped = Math.max(0, Math.min(REASONING_SCRUB_MAX_INDEX, levelIndex));
  const lo = Math.floor(clamped);
  const hi = Math.min(REASONING_SCRUB_MAX_INDEX, lo + 1);
  const frac = clamped - lo;
  const bank = isDark ? AURORA_HALO_SPECTRUM_DARK : AURORA_HALO_SPECTRUM_LIGHT;
  return [
    lerpRgb(bank[lo][0], bank[hi][0], frac),
    lerpRgb(bank[lo][1], bank[hi][1], frac),
    lerpRgb(bank[lo][2], bank[hi][2], frac),
    lerpRgb(bank[lo][3], bank[hi][3], frac),
  ];
}

export interface ModelReasoningCapability {
  readonly supported: boolean;
  readonly canDisable: boolean;
  readonly efforts?: readonly string[];
}

/** 生成按 (provider, modelId) 独立记忆思考深度的存储键。 */
export function buildModelReasoningKey(provider?: string | null, modelId?: string | null): string {
  const id = (modelId ?? '').trim();
  if (!id) return '';
  const slug = (provider ?? '').trim().toLowerCase();
  return `${slug}::${id}`;
}

/** 根据模型目录能力位解析思考深度调节权限（缺省视为可调、可关闭）。 */
export function resolveModelReasoningCapability(entry?: {
  capabilities?: { reasoning?: boolean; can_disable_reasoning?: boolean | null; reasoning_efforts?: readonly string[] | null } | null;
} | null): ModelReasoningCapability {
  const caps = entry?.capabilities;
  return {
    supported: caps?.reasoning !== false,
    canDisable: caps?.can_disable_reasoning !== false,
    ...(Array.isArray(caps?.reasoning_efforts) ? { efforts: caps.reasoning_efforts } : {}),
  };
}

/** 在模型能力约束下归一化目标思考深度。 */
export function resolveEffectiveReasoningLevel(
  rawLevel: string | null | undefined,
  capability: ModelReasoningCapability,
): ReasoningScrubLevel {
  if (!capability.supported) return 'none';
  const normalized = normalizeReasoningScrubLevel(rawLevel);
  if (!capability.canDisable && normalized === 'none') return 'default';
  return reasoningLevelsForModel(capability.efforts).includes(normalized) ? normalized : 'default';
}

export const REASONING_SCRUB_MAX_INDEX = REASONING_SCRUB_STOPS.length - 1;
const MAGNETIC_DETENT_RADIUS = 0.14;
const MAGNETIC_DETENT_PULL = 0.35;
const SPRING_STIFFNESS = 380;
const SPRING_DAMPING = 27;

export function normalizeReasoningScrubLevel(raw?: string | null): ReasoningScrubLevel {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (key === 'none' || key === 'off') return 'none';
  return EFFORTS.find(level => level === key) ?? 'default';
}

export function reasoningLevelToIndex(raw?: string | null, levels = FALLBACK_LEVELS): number {
  const index = levels.indexOf(normalizeReasoningScrubLevel(raw));
  return index < 0 ? 1 : index;
}

export function indexToReasoningLevel(index: number, levels = FALLBACK_LEVELS): ReasoningScrubLevel {
  if (!Number.isFinite(index)) return 'default';
  return levels[Math.max(0, Math.min(levels.length - 1, Math.round(index)))];
}

/** 计算轨道指针横坐标对应的连续位置与磁吸吸附位置。 */
export function computeScrubPosition(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  maxIndex = REASONING_SCRUB_MAX_INDEX,
): { continuous: number; magnetic: number; nearestIndex: number } {
  const safeWidth = rectWidth > 0 ? rectWidth : 1;
  const ratio = Math.max(0, Math.min(1, (clientX - rectLeft) / safeWidth));
  const continuous = ratio * maxIndex;
  const nearestIndex = Math.max(0, Math.min(maxIndex, Math.round(continuous)));
  const dist = continuous - nearestIndex;
  const magnetic = Math.abs(dist) < MAGNETIC_DETENT_RADIUS ? nearestIndex + dist * MAGNETIC_DETENT_PULL : continuous;
  return { continuous, magnetic, nearestIndex };
}

/** 单步弹簧阻尼积分（用于松手后平滑落位与点选切档）。 */
export function stepSpringPhysics(
  pos: number,
  vel: number,
  target: number,
  dtSec: number,
): { pos: number; vel: number; settled: boolean } {
  const dt = Math.max(0, Math.min(0.032, dtSec));
  const force = (target - pos) * SPRING_STIFFNESS;
  const nextVel = vel + (force - vel * SPRING_DAMPING) * dt;
  const nextPos = pos + nextVel * dt;
  if (Math.abs(target - nextPos) < 0.0008 && Math.abs(nextVel) < 0.004) {
    return { pos: target, vel: 0, settled: true };
  }
  return { pos: nextPos, vel: nextVel, settled: false };
}

/** 计算缩微星核某一层谐波细环上的采样点（局部坐标，相对圆心）。 */
export function computeNeuralRingPoint(
  theta: number,
  baseRadius: number,
  layer: number,
  amp: number,
  phase: number,
): { x: number; y: number } {
  const freq = 3 + layer * 2;
  const layerRadius = baseRadius * (0.76 + layer * 0.095);
  const harmonic =
    amp > 0.05
      ? Math.sin(theta * freq + phase * 2.1) * (amp * 0.42) +
        Math.cos(theta * (freq - 1) - phase * 1.5) * (amp * 0.24)
      : 0;
  const radius = layerRadius + harmonic * (layer === 0 ? 0.35 : 1);
  return {
    x: Math.cos(theta) * radius,
    y: Math.sin(theta) * radius,
  };
}

/** 判定当前宿主页面是否处于暗色皮肤（自动适配深浅两套主题与移动端外观）。 */
export function detectDarkThemeSurface(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc || !doc.documentElement) return true;
  const root = doc.documentElement;
  const variant = root.getAttribute('data-variant') || root.getAttribute('data-appearance');
  if (variant === 'light') return false;
  if (variant === 'dark') return true;
  const theme = root.getAttribute('data-theme') || '';
  return fluxAppearance(theme) === 'dark';
}

function formatRgba(r: number, g: number, b: number, alpha: number): string {
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha.toFixed(3)})`;
}

function formatRgb(r: number, g: number, b: number): string {
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

interface DustMote {
  u: number;
  life: number;
  spd: number;
  dirY: number;
  spreadY: number;
  driftX: number;
  size: number;
}

function createDustMotes(count = 30): DustMote[] {
  const motes: DustMote[] = [];
  for (let i = 0; i < count; i += 1) {
    // 确定性伪随机分布：首次渲染与多次挂载视觉稳定、不闪烁跳变
    const seed = (i + 1) * 1.61803398875;
    const frac = (v: number): number => v - Math.floor(v);
    motes.push({
      u: frac(seed * 3.17),
      life: frac(seed * 7.31),
      spd: 0.22 + frac(seed * 5.23) * 0.36,
      dirY: i % 5 < 3 ? -1 : 1,
      spreadY: 6 + frac(seed * 11.41) * 14,
      driftX: (frac(seed * 13.73) - 0.5) * 14,
      size: 0.55 + frac(seed * 17.19) * 0.65,
    });
  }
  return motes;
}

export interface ReasoningDepthScrubberOptions {
  initialLevel?: string;
  supported?: boolean;
  canDisable?: boolean;
  onSelectLevel: (level: ReasoningScrubLevel) => void;
  isDark?: () => boolean;
}

export interface ReasoningDepthScrubberHandle {
  setLevel(level: string): void;
  setCapability(cap: Partial<ModelReasoningCapability>): void;
  dispose(): void;
}

const activeScrubbersByRoot = new WeakMap<HTMLElement, ReasoningDepthScrubberHandle>();

/** 获取已挂载在指定根节点上的思考深度推拉器句柄（防止多控制器重复挂载竞争）。 */
export function getMountedReasoningDepthScrubber(
  root: HTMLElement | null | undefined,
): ReasoningDepthScrubberHandle | null {
  if (!root) return null;
  return activeScrubbersByRoot.get(root) ?? null;
}

/**
 * 挂载 48px 极简推拉交互与 Apple Intelligence 极光棱镜环 Canvas 动效到已有 DOM 容器。
 *
 * 期望容器内部包含：
 *   - `.reasoning-scrub__canvas`（透明无界画布）
 *   - `.reasoning-scrub__core`（38×38 星核占位）
 *   - `.reasoning-scrub__track`（交互热区，role="slider"）
 *   - `.reasoning-scrub__hairline`（1.5px 丝线基轨）
 *   - `.reasoning-scrub__fill`（激活段流光丝线）
 *   - `.reasoning-scrub__needle`（3×12 精密垂直光针）
 *   - `.reasoning-scrub__tick[data-tick]`（1px 刻痕）
 *   - `.reasoning-scrub__stop[data-level]`（可点击档位字）
 */
export function mountReasoningDepthScrubber(
  root: HTMLElement,
  options: ReasoningDepthScrubberOptions,
): ReasoningDepthScrubberHandle {
  activeScrubbersByRoot.get(root)?.dispose();
  let supported = options.supported !== false;
  let canDisable = options.canDisable !== false;
  const stopEls = [...root.querySelectorAll<HTMLElement>('.reasoning-scrub__stop')];
  const levels = stopEls.length ? stopEls.map(btn => normalizeReasoningScrubLevel(btn.getAttribute('data-level'))) : FALLBACK_LEVELS;
  const maxIndex = Math.max(1, levels.length - 1);
  const paletteAt = (index: number) => REASONING_SCRUB_STOPS[Math.round(index / maxIndex * REASONING_SCRUB_MAX_INDEX)];
  const minStopIndex = (): number => (canDisable ? 0 : 1);
  const clampForCapability = (idx: number): number => {
    if (!supported) return 0;
    return Math.max(minStopIndex(), Math.min(maxIndex, Math.round(idx)));
  };

  let targetIndex = clampForCapability(reasoningLevelToIndex(options.initialLevel, levels));
  let pos = targetIndex;
  let vel = 0;
  let burst = 0;
  let dragging = false;
  let downX = 0;
  let moved = false;
  let disposed = false;
  let rafId: number | null = null;

  const initialDark = options.isDark ? options.isDark() : detectDarkThemeSurface(root.ownerDocument);
  const initStop = paletteAt(targetIndex);
  const initRgb = initialDark ? initStop.rgbDark : initStop.rgbLight;
  const initRgb2 = initialDark ? initStop.rgbDarkSecondary : initStop.rgbLightSecondary;

  const anim = {
    r: initRgb[0],
    g: initRgb[1],
    b: initRgb[2],
    r2: initRgb2[0],
    g2: initRgb2[1],
    b2: initRgb2[2],
    rings: initStop.rings,
    amp: initStop.amp,
    rot: initStop.rotSpeed,
    motes: initStop.motes,
    mist: initStop.mist,
    phase: 0,
  };

  const canvas = root.querySelector<HTMLCanvasElement>('.reasoning-scrub__canvas');
  const coreSlot = root.querySelector<HTMLElement>('.reasoning-scrub__core');
  const trackZone = root.querySelector<HTMLElement>('.reasoning-scrub__track');
  const hairline = root.querySelector<HTMLElement>('.reasoning-scrub__hairline');
  const solidTrack = root.getAttribute('data-track-style') === 'solid';
  const fillEl = root.querySelector<HTMLElement>('.reasoning-scrub__fill');
  const needleEl = root.querySelector<HTMLElement>('.reasoning-scrub__needle');
  const tickEls = [...root.querySelectorAll<HTMLElement>('.reasoning-scrub__tick')];
  const valueEl = root.querySelector<HTMLElement>('.reasoning-scrub__value');

  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const syncAriaAndStops = (idx: number): void => {
    const level = indexToReasoningLevel(idx, levels);
    root.classList?.toggle('is-unsupported', !supported);
    if (trackZone) {
      trackZone.setAttribute('aria-valuemin', String(supported ? minStopIndex() : 0));
      trackZone.setAttribute('aria-valuemax', String(maxIndex));
      trackZone.setAttribute('aria-valuenow', String(idx));
      trackZone.setAttribute('aria-valuetext', level);
      trackZone.setAttribute('aria-disabled', supported ? 'false' : 'true');
      trackZone.dataset.level = level;
    }
    const minIdx = minStopIndex();
    stopEls.forEach((btn) => {
      const btnLevel = btn.getAttribute('data-level');
      const btnIdx = btnLevel ? reasoningLevelToIndex(btnLevel, levels) : -1;
      const locked = !supported || btnIdx < minIdx;
      const active = supported && btnLevel === level;
      if (active && valueEl) valueEl.textContent = btn.textContent;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('is-locked', locked);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.setAttribute('aria-disabled', locked ? 'true' : 'false');
      if ('disabled' in btn) {
        (btn as HTMLButtonElement).disabled = locked;
      }
    });
  };

  const applySelection = (nextIndex: number, fromDrag: boolean, emit: boolean): void => {
    if (!supported) {
      targetIndex = 0;
      pos = 0;
      vel = 0;
      burst = 0;
      syncAriaAndStops(0);
      if (reducedMotion) renderSingleFrame(0);
      return;
    }
    const clamped = clampForCapability(nextIndex);
    const changed = clamped !== targetIndex;
    targetIndex = clamped;
    if (!fromDrag) {
      vel += (clamped - pos) * 5;
      if (changed && clamped > 0) burst = 1;
    }
    syncAriaAndStops(clamped);
    if (emit && changed) {
      options.onSelectLevel(indexToReasoningLevel(clamped, levels));
    }
    if (reducedMotion) {
      pos = clamped;
      renderSingleFrame(0);
    }
  };

  const renderSingleFrame = (dt: number): void => {
    const dark = options.isDark ? options.isDark() : detectDarkThemeSurface(root.ownerDocument);
    if (!dragging) {
      if (reducedMotion) {
        pos = targetIndex;
        vel = 0;
      } else {
        const stepped = stepSpringPhysics(pos, vel, targetIndex, dt);
        pos = stepped.pos;
        vel = stepped.vel;
      }
    }
    if (burst > 0) {
      burst = reducedMotion ? 0 : Math.max(0, burst - dt * 2.1);
    }

    const effectiveIdx = supported ? targetIndex : 0;
    const stop = paletteAt(effectiveIdx);
    const targetRgb = dark ? stop.rgbDark : stop.rgbLight;
    const targetRgb2 = dark ? stop.rgbDarkSecondary : stop.rgbLightSecondary;
    const ease = reducedMotion ? 1 : 0.09;

    anim.r += (targetRgb[0] - anim.r) * ease;
    anim.g += (targetRgb[1] - anim.g) * ease;
    anim.b += (targetRgb[2] - anim.b) * ease;
    anim.r2 += (targetRgb2[0] - anim.r2) * ease;
    anim.g2 += (targetRgb2[1] - anim.g2) * ease;
    anim.b2 += (targetRgb2[2] - anim.b2) * ease;
    anim.rings += (stop.rings - anim.rings) * ease;
    anim.amp += (stop.amp - anim.amp) * ease;
    anim.rot += (stop.rotSpeed - anim.rot) * ease;
    anim.motes += (stop.motes - anim.motes) * ease;
    anim.mist += (stop.mist - anim.mist) * ease;
    if (!reducedMotion) {
      anim.phase += dt * anim.rot;
    }

    const continuousPos = supported ? pos : 0;
    const ratio = Math.max(0, Math.min(1, continuousPos / maxIndex));
    const levelL = ratio * REASONING_SCRUB_MAX_INDEX;
    const energy = levelL / REASONING_SCRUB_MAX_INDEX;
    const spec = sampleAuroraHaloSpectrum(levelL, dark);

    if (fillEl && needleEl) {
      fillEl.style.width = `${(ratio * 100).toFixed(2)}%`;
      needleEl.style.left = fillEl.style.width;
    }
    if (fillEl && needleEl && !solidTrack) {
      if (effectiveIdx === 0 || ratio <= 0.005) {
        fillEl.style.background = 'transparent';
        fillEl.style.boxShadow = 'none';
      } else {
        fillEl.style.background = `linear-gradient(90deg, ${formatRgba(spec[0][0], spec[0][1], spec[0][2], 0.88)} 0%, ${formatRgba(spec[1][0], spec[1][1], spec[1][2], 0.94)} 28%, ${formatRgba(spec[2][0], spec[2][1], spec[2][2], 0.94)} 56%, ${formatRgba(spec[3][0], spec[3][1], spec[3][2], 0.96)} 82%, ${formatRgba(spec[0][0], spec[0][1], spec[0][2], 0.88)} 100%)`;
        fillEl.style.backgroundSize = '220% 100%';
        fillEl.style.animationDuration = `${(4.4 - energy * 2.6).toFixed(2)}s`;
        fillEl.style.boxShadow = `0 0 ${(6 + anim.mist * 10).toFixed(1)}px ${formatRgba(spec[1][0], spec[1][1], spec[1][2], dark ? 0.42 : 0.24)}`;
      }
      needleEl.style.background =
        effectiveIdx === 0
          ? dark
            ? formatRgba(200, 206, 218, 0.65)
            : formatRgba(71, 85, 105, 0.65)
          : formatRgb(anim.r, anim.g, anim.b);
      needleEl.style.boxShadow =
        effectiveIdx === 0
          ? 'none'
          : `0 0 ${(6 + anim.mist * 10).toFixed(1)}px ${formatRgba(anim.r, anim.g, anim.b, dark ? 0.58 : 0.36)}`;

      const minIdx = minStopIndex();
      tickEls.forEach((tk) => {
        const tickIdx = Number(tk.getAttribute('data-tick') ?? '-1');
        const active = supported && tickIdx === effectiveIdx;
        const locked = !supported || tickIdx < minIdx;
        const passed = supported && tickIdx <= continuousPos + 0.06 && effectiveIdx > 0;
        tk.classList.toggle('is-locked', locked);
        tk.style.height = active ? '0px' : '4px';
        tk.style.backgroundColor = passed ? formatRgba(anim.r, anim.g, anim.b, 0.65) : '';
      });
    }

    if (!canvas || !coreSlot || !trackZone) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const physW = Math.round(width * dpr);
    const physH = Math.round(height * dpr);
    if (canvas.width !== physW || canvas.height !== physH) {
      canvas.width = physW;
      canvas.height = physH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const cvRect = canvas.getBoundingClientRect();
    const sRect = coreSlot.getBoundingClientRect();

    // 方案 3：Apple Intelligence 极光棱镜环（全主题透明背景 + source-over 保留虹彩色散 + 转速随思考等级递增）
    const cx = sRect.left - cvRect.left + sRect.width * 0.5;
    const cy = sRect.top - cvRect.top + sRect.height * 0.5;
    const baseR = Math.min(sRect.width, sRect.height) * 0.36;
    const ringR = baseR * (0.78 + burst * 0.06);

    if (levelL < 0.12) {
      const restW = Math.max(2.2, baseR * 0.18);
      ctx.strokeStyle = formatRgba(148, 156, 170, 0.34);
      ctx.lineWidth = restW;
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = formatRgba(255, 255, 255, 0.32);
      ctx.lineWidth = restW * 0.42;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, -Math.PI * 0.85, -Math.PI * 0.42);
      ctx.stroke();
      return;
    }

    // 1. 柔和光谱外晕
    const bloomR = ringR * 1.48;
    const aura = ctx.createRadialGradient(cx, cy, ringR * 0.45, cx, cy, bloomR);
    aura.addColorStop(0, formatRgba(spec[0][0], spec[0][1], spec[0][2], 0));
    aura.addColorStop(0.55, formatRgba(spec[1][0], spec[1][1], spec[1][2], 0.24 * energy));
    aura.addColorStop(1, formatRgba(spec[2][0], spec[2][1], spec[2][2], 0));
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, bloomR, 0, Math.PI * 2);
    ctx.fill();

    // 2. 分段可变厚度光谱流环（source-over 混合保留高饱和极光色带，浅色/深色透明底一致不发白）
    const segs = 48;
    const passes = levelL > 1.8 ? 2 : 1;
    const spinPhase = anim.phase;

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round';

    for (let pass = 0; pass < passes; pass += 1) {
      const eccX = pass === 0 ? 0 : Math.cos(spinPhase * 0.72) * baseR * 0.08 * energy;
      const eccY = pass === 0 ? 0 : Math.sin(spinPhase * 0.72) * baseR * 0.08 * energy;
      const passShift = pass * 2.1;

      for (let i = 0; i < segs; i += 1) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1.08) / segs) * Math.PI * 2;
        const aMid = (a0 + a1) * 0.5;

        const dirPhase = pass === 0 ? 1.0 : -0.82;
        const phasePos = (((aMid + spinPhase * dirPhase + passShift) / (Math.PI * 2)) % 1 + 1) % 1;
        const sScaled = phasePos * 4;
        const sLo = Math.floor(sScaled) % 4;
        const sHi = (sLo + 1) % 4;
        const color = lerpRgb(spec[sLo], spec[sHi], sScaled - Math.floor(sScaled));

        const swell = 0.55 + 0.45 * Math.sin(aMid * 2 - spinPhase + passShift);
        const rLocal = ringR + Math.sin(aMid * 3 + spinPhase * 0.8 + passShift) * baseR * 0.045 * energy;
        const wBase = baseR * (0.12 + 0.08 * energy) * (0.75 + 0.45 * swell);

        const x0 = cx + eccX + Math.cos(a0) * rLocal;
        const y0 = cy + eccY + Math.sin(a0) * rLocal;
        const x1 = cx + eccX + Math.cos(a1) * rLocal;
        const y1 = cy + eccY + Math.sin(a1) * rLocal;

        ctx.strokeStyle = formatRgba(color[0], color[1], color[2], 0.20 * (0.5 + 0.5 * energy));
        ctx.lineWidth = wBase * 1.85;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        ctx.strokeStyle = formatRgba(
          color[0],
          color[1],
          color[2],
          (pass === 0 ? 0.86 : 0.58) * (0.5 + 0.5 * energy),
        );
        ctx.lineWidth = pass === 0 ? wBase : wBase * 0.72;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }

    // 3. 水晶高光弧（随等级加速旋转）
    ctx.strokeStyle = formatRgba(255, 255, 255, 0.42 + 0.24 * energy);
    ctx.lineWidth = Math.max(0.85, baseR * 0.055);
    const hlRot = spinPhase * 0.85;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, hlRot - Math.PI * 0.72, hlRot - Math.PI * 0.32);
    ctx.stroke();

    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();

    if (burst > 0.01) {
      ctx.strokeStyle = formatRgba(spec[3][0], spec[3][1], spec[3][2], burst * 0.52);
      ctx.lineWidth = Math.max(1, baseR * 0.06);
      ctx.beginPath();
      ctx.arc(cx, cy, ringR * (1 + (1 - burst) * 0.36), 0, Math.PI * 2);
      ctx.stroke();
    }
  };

  const handleStopClick = (ev: Event): void => {
    ev.stopPropagation();
    if (!supported) return;
    const btn = ev.currentTarget as HTMLElement;
    const rawLevel = btn.getAttribute('data-level');
    if (!rawLevel) return;
    const idx = reasoningLevelToIndex(rawLevel, levels);
    if (idx < minStopIndex()) return;
    applySelection(idx, false, true);
  };

  const handlePointerDown = (ev: PointerEvent): void => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest('.reasoning-scrub__stop')) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!supported) return;
    dragging = true;
    moved = false;
    downX = ev.clientX;
    root.setAttribute?.('data-dragging', 'true');
    trackZone?.classList.add('is-dragging');
    try {
      trackZone?.setPointerCapture?.(ev.pointerId);
    // gate-degrade: 部分合成事件或虚拟 DOM 不支持 setPointerCapture，静默降级为普通拖拽
    } catch {}
    const ref = hairline ?? trackZone;
    if (!ref) return;
    const rect = ref.getBoundingClientRect();
    const next = computeScrubPosition(ev.clientX, rect.left, rect.width, maxIndex);
    const clampedCont = Math.max(minStopIndex(), next.continuous);
    pos = clampedCont;
    applySelection(next.nearestIndex, true, true);
    renderSingleFrame(0);
  };

  const handlePointerMove = (ev: PointerEvent): void => {
    if (!dragging || !supported) return;
    if (Math.abs(ev.clientX - downX) >= 3) {
      moved = true;
    }
    const ref = hairline ?? trackZone;
    if (!ref) return;
    const rect = ref.getBoundingClientRect();
    const next = computeScrubPosition(ev.clientX, rect.left, rect.width, maxIndex);
    // 拖拽期严格 1:1 连续跟随鼠标横坐标，禁用磁吸减速区，松手后交由物理弹簧柔顺落位
    const clampedCont = Math.max(minStopIndex(), next.continuous);
    pos = clampedCont;
    const clampedNearest = clampForCapability(next.nearestIndex);
    if (clampedNearest !== targetIndex) {
      applySelection(clampedNearest, true, true);
    }
    renderSingleFrame(0);
  };

  const finishPointerDrag = (ev: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    root.removeAttribute?.('data-dragging');
    trackZone?.classList.remove('is-dragging');
    try {
      trackZone?.releasePointerCapture?.(ev.pointerId);
    // gate-degrade: 若指针捕获已由系统提前释放，忽略 releasePointerCapture 抛错
    } catch {}
    if (moved && supported) {
      applySelection(Math.round(pos), false, true);
    }
  };

  const handleKeyDown = (ev: KeyboardEvent): void => {
    if (!supported) return;
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      applySelection(targetIndex + 1, false, true);
      return;
    }
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      applySelection(targetIndex - 1, false, true);
      return;
    }
    if (ev.key === 'Home') {
      ev.preventDefault();
      ev.stopPropagation();
      applySelection(minStopIndex(), false, true);
      return;
    }
    if (ev.key === 'End') {
      ev.preventDefault();
      ev.stopPropagation();
      applySelection(maxIndex, false, true);
    }
  };

  stopEls.forEach((btn) => btn.addEventListener('click', handleStopClick));
  trackZone?.addEventListener('pointerdown', handlePointerDown);
  trackZone?.addEventListener('pointermove', handlePointerMove);
  trackZone?.addEventListener('pointerup', finishPointerDrag);
  trackZone?.addEventListener('pointercancel', finishPointerDrag);
  trackZone?.addEventListener('keydown', handleKeyDown);

  syncAriaAndStops(targetIndex);
  renderSingleFrame(0);

  let lastTs = typeof performance !== 'undefined' ? performance.now() : 0;
  const loop = (now: number): void => {
    if (disposed) return;
    const dt = Math.min(0.032, Math.max(0, (now - lastTs) / 1000));
    lastTs = now;
    renderSingleFrame(dt);
    if (!reducedMotion && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(loop);
    }
  };

  if (!reducedMotion && typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(loop);
  }

  const handle: ReasoningDepthScrubberHandle = {
    setLevel(level: string): void {
      if (dragging) return;
      applySelection(reasoningLevelToIndex(level, levels), false, false);
    },
    setCapability(cap: Partial<ModelReasoningCapability>): void {
      const nextSupported = typeof cap.supported === 'boolean' ? cap.supported : supported;
      const nextCanDisable = typeof cap.canDisable === 'boolean' ? cap.canDisable : canDisable;
      if (dragging || (nextSupported === supported && nextCanDisable === canDisable)) {
        return;
      }
      supported = nextSupported;
      canDisable = nextCanDisable;
      applySelection(targetIndex, false, false);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      dragging = false;
      root.removeAttribute?.('data-dragging');
      if (activeScrubbersByRoot.get(root) === handle) {
        activeScrubbersByRoot.delete(root);
      }
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      stopEls.forEach((btn) => btn.removeEventListener('click', handleStopClick));
      trackZone?.removeEventListener('pointerdown', handlePointerDown);
      trackZone?.removeEventListener('pointermove', handlePointerMove);
      trackZone?.removeEventListener('pointerup', finishPointerDrag);
      trackZone?.removeEventListener('pointercancel', finishPointerDrag);
      trackZone?.removeEventListener('keydown', handleKeyDown);
    },
  };
  activeScrubbersByRoot.set(root, handle);
  return handle;
}
