/**
 * 极简克制 48px 思考深度推拉引擎（方案 A · 极细游标光针 + 38px 腕表级缩微星核）
 *
 * 【设计意图 (Why)】
 *   桌面端输入舱（纯 HTML 模板）与移动端抽屉（React 组件）共用同一套物理弹簧、磁吸阻尼与
 *   Canvas 38px 纯几何 1→5 环缩微星核算法，彻底杜绝两套实现视觉与手感漂移。
 *   左侧 38px 缩微星核用 1→5 层 3D 陀螺细环表达从「关闭」到「最高」的能量层级，
 *   右侧 1.5px 极细游标丝线 + 1px 微刻痕 + 3×12px 垂直光针 + 极克制微米级浮尘提供直观推拉手感。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 纯 Node 单测无 `window`/`requestAnimationFrame`/`CanvasRenderingContext2D`，所有物理数学与档位归一化
 *      必须保持零 DOM 纯函数，挂载函数在缺 DOM 或 `getContext('2d') === null` 时安全降级；
 *   2. 弹窗收起或卸载必须通过 `dispose()` 取消 rAF 与指针监听，严禁隐藏态后台空转烧 CPU；
 *   3. `prefers-reduced-motion: reduce` 下只绘静态单帧，不做连续旋转。
 *
 * 【约束与规则 (Rules)】
 *   - 档位顺序按思考强度严格递增：`none` → `default` → `low` → `high` → `max`；
 *   - 历史别名 `off` 归一到 `none`、`medium` 归一到 `high`、未知/空值回退 `default`；
 *   - 全程严格 TypeScript 类型，禁止 `as any` 与空 `catch {}`。
 */

export type ReasoningScrubLevel = 'none' | 'default' | 'low' | 'high' | 'max';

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
    rotSpeed: 0.35,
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
    rotSpeed: 0.72,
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
    rotSpeed: 1.18,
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
    rotSpeed: 1.75,
    motes: 30,
    mist: 0.65,
  },
]);

export const REASONING_SCRUB_MAX_INDEX = REASONING_SCRUB_STOPS.length - 1;
const MAGNETIC_DETENT_RADIUS = 0.14;
const MAGNETIC_DETENT_PULL = 0.35;
const SPRING_STIFFNESS = 380;
const SPRING_DAMPING = 27;

/** 将任意思考等级字符串归一到五档合法值（兼容历史别名 off / medium）。 */
export function normalizeReasoningScrubLevel(raw?: string | null): ReasoningScrubLevel {
  const key = (raw ?? '').trim().toLowerCase();
  if (key === 'none' || key === 'off') return 'none';
  if (key === 'low') return 'low';
  if (key === 'high' || key === 'medium') return 'high';
  if (key === 'max') return 'max';
  return 'default';
}

/** 档位 → 轨道下标 `[0..4]`。 */
export function reasoningLevelToIndex(raw?: string | null): number {
  const normalized = normalizeReasoningScrubLevel(raw);
  const found = REASONING_SCRUB_STOPS.find((stop) => stop.level === normalized);
  return found ? found.index : 1;
}

/** 轨道下标 → 档位（自动夹取到 `[0..4]` 并四舍五入）。 */
export function indexToReasoningLevel(index: number): ReasoningScrubLevel {
  if (!Number.isFinite(index)) return 'default';
  const clamped = Math.max(0, Math.min(REASONING_SCRUB_MAX_INDEX, Math.round(index)));
  return REASONING_SCRUB_STOPS[clamped].level;
}

/** 计算轨道指针横坐标对应的连续位置与磁吸吸附位置。 */
export function computeScrubPosition(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
): { continuous: number; magnetic: number; nearestIndex: number } {
  const safeWidth = rectWidth > 0 ? rectWidth : 1;
  const ratio = Math.max(0, Math.min(1, (clientX - rectLeft) / safeWidth));
  const continuous = ratio * REASONING_SCRUB_MAX_INDEX;
  const nearestIndex = Math.max(0, Math.min(REASONING_SCRUB_MAX_INDEX, Math.round(continuous)));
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

/** 判定当前宿主页面是否处于暗色皮肤（自动适配全部 5 套皮肤与移动端外观）。 */
export function detectDarkThemeSurface(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc || !doc.documentElement) return true;
  const root = doc.documentElement;
  const variant = root.getAttribute('data-variant') || root.getAttribute('data-appearance');
  if (variant === 'light') return false;
  if (variant === 'dark') return true;
  const theme = root.getAttribute('data-theme') || '';
  if (theme === 'jade-white' || theme === 'suet-jade' || theme === 'warm-paper' || theme === 'ayu-light') {
    return false;
  }
  return true;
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
  onSelectLevel: (level: ReasoningScrubLevel) => void;
  isDark?: () => boolean;
}

export interface ReasoningDepthScrubberHandle {
  setLevel(level: string): void;
  dispose(): void;
}

/**
 * 挂载 48px 极简推拉交互与 38px 腕表级缩微星核 Canvas 动效到已有 DOM 容器。
 *
 * 期望容器内部包含：
 *   - `.reasoning-scrub__canvas`（透明无界画布）
 *   - `.reasoning-scrub__core`（38×38 星核占位）
 *   - `.reasoning-scrub__track`（交互热区，role="slider"）
 *   - `.reasoning-scrub__hairline`（1.5px 丝线基轨）
 *   - `.reasoning-scrub__fill`（激活段流光丝线）
 *   - `.reasoning-scrub__needle`（3×12 精密垂直光针）
 *   - `.reasoning-scrub__tick[data-tick]`（5 道 1px 刻痕）
 *   - `.reasoning-scrub__stop[data-level]`（5 档可点击档位字）
 */
export function mountReasoningDepthScrubber(
  root: HTMLElement,
  options: ReasoningDepthScrubberOptions,
): ReasoningDepthScrubberHandle {
  let targetIndex = reasoningLevelToIndex(options.initialLevel);
  let pos = targetIndex;
  let vel = 0;
  let dragging = false;
  let downX = 0;
  let moved = false;
  let disposed = false;
  let rafId: number | null = null;

  const initialDark = options.isDark ? options.isDark() : detectDarkThemeSurface(root.ownerDocument);
  const initStop = REASONING_SCRUB_STOPS[targetIndex];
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

  const motes = createDustMotes(30);
  const canvas = root.querySelector<HTMLCanvasElement>('.reasoning-scrub__canvas');
  const coreSlot = root.querySelector<HTMLElement>('.reasoning-scrub__core');
  const trackZone = root.querySelector<HTMLElement>('.reasoning-scrub__track');
  const hairline = root.querySelector<HTMLElement>('.reasoning-scrub__hairline');
  const fillEl = root.querySelector<HTMLElement>('.reasoning-scrub__fill');
  const needleEl = root.querySelector<HTMLElement>('.reasoning-scrub__needle');
  const tickEls = [...root.querySelectorAll<HTMLElement>('.reasoning-scrub__tick')];
  const stopEls = [...root.querySelectorAll<HTMLElement>('.reasoning-scrub__stop')];

  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const syncAriaAndStops = (idx: number): void => {
    const level = indexToReasoningLevel(idx);
    if (trackZone) {
      trackZone.setAttribute('aria-valuenow', String(idx));
      trackZone.setAttribute('aria-valuetext', level);
      trackZone.dataset.level = level;
    }
    stopEls.forEach((btn) => {
      const btnLevel = btn.getAttribute('data-level');
      const active = btnLevel === level;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };

  const applySelection = (nextIndex: number, fromDrag: boolean, emit: boolean): void => {
    const clamped = Math.max(0, Math.min(REASONING_SCRUB_MAX_INDEX, Math.round(nextIndex)));
    const changed = clamped !== targetIndex;
    targetIndex = clamped;
    if (!fromDrag) {
      vel += (clamped - pos) * 5;
    }
    syncAriaAndStops(clamped);
    if (emit && changed) {
      options.onSelectLevel(indexToReasoningLevel(clamped));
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

    const stop = REASONING_SCRUB_STOPS[targetIndex];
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

    const ratio = Math.max(0, Math.min(1, pos / REASONING_SCRUB_MAX_INDEX));

    if (fillEl && needleEl) {
      fillEl.style.width = `${(ratio * 100).toFixed(2)}%`;
      fillEl.style.background = `linear-gradient(90deg, ${formatRgba(anim.r2, anim.g2, anim.b2, 0.25)} 0%, ${formatRgba(anim.r, anim.g, anim.b, 0.65 + anim.mist * 0.35)} 100%)`;
      needleEl.style.left = `${(ratio * 100).toFixed(2)}%`;
      needleEl.style.background =
        targetIndex === 0
          ? dark
            ? formatRgba(200, 206, 218, 0.65)
            : formatRgba(71, 85, 105, 0.65)
          : formatRgb(anim.r, anim.g, anim.b);
      needleEl.style.boxShadow =
        targetIndex === 0
          ? 'none'
          : `0 0 ${(6 + anim.mist * 10).toFixed(1)}px ${formatRgba(anim.r, anim.g, anim.b, dark ? 0.55 : 0.32)}`;

      tickEls.forEach((tk) => {
        const tickIdx = Number(tk.getAttribute('data-tick') ?? '-1');
        const active = tickIdx === targetIndex;
        const passed = tickIdx <= pos + 0.06 && targetIndex > 0;
        tk.style.height = active ? '0px' : passed ? '5px' : '4px';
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
    const zRect = (hairline ?? trackZone).getBoundingClientRect();

    // 1. 左侧 38px 腕表级纯几何缩微星核
    const cx = sRect.left - cvRect.left + sRect.width * 0.5;
    const cy = sRect.top - cvRect.top + sRect.height * 0.5;
    const baseR = 13.2;

    if (anim.mist > 0.02) {
      const coronaR = 22 + anim.mist * 8;
      const cg = ctx.createRadialGradient(cx, cy, 1, cx, cy, coronaR);
      cg.addColorStop(0, formatRgba(anim.r, anim.g, anim.b, (dark ? 0.22 : 0.14) * anim.mist));
      cg.addColorStop(1, formatRgba(anim.r, anim.g, anim.b, 0));
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(cx, cy, coronaR, 0, Math.PI * 2);
      ctx.fill();
    }

    const segments = 64;
    for (let layer = 0; layer < 5; layer += 1) {
      const vis = Math.max(0, Math.min(1, anim.rings - layer));
      if (vis <= 0.01) continue;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(anim.phase * (layer % 2 === 0 ? 1 : -0.78) + layer * 0.72);
      const scaleY = layer === 0 ? 1 : 0.58 + 0.42 * Math.sin(anim.phase * 0.55 + layer * 1.15);
      ctx.scale(1, scaleY);

      ctx.beginPath();
      for (let s = 0; s <= segments; s += 1) {
        const theta = (s / segments) * Math.PI * 2;
        const pt = computeNeuralRingPoint(theta, baseR, layer, anim.amp, anim.phase);
        if (s === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();

      const useSec = layer % 2 === 1;
      const baseAlpha = targetIndex === 0 ? 0.34 : 0.72 - layer * 0.1;
      ctx.strokeStyle = useSec
        ? formatRgba(anim.r2, anim.g2, anim.b2, baseAlpha * vis)
        : formatRgba(anim.r, anim.g, anim.b, baseAlpha * vis);
      ctx.lineWidth = layer === 0 ? 1.25 : 0.88;
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = formatRgba(anim.r, anim.g, anim.b, targetIndex === 0 ? 0.32 : 0.88);
    ctx.beginPath();
    ctx.arc(cx, cy, 1.8 + anim.mist * 1.1, 0, Math.PI * 2);
    ctx.fill();

    // 2. 右侧游标聚焦轻雾与微米级浮尘（无边框裁剪，柔和溢散）
    if (anim.mist > 0.03 && zRect.width > 0) {
      const zL = zRect.left - cvRect.left;
      const zW = zRect.width;
      const lineY = zRect.top - cvRect.top + zRect.height * 0.5;
      const focusX = zL + ratio * zW;

      const glowR = 16 + anim.mist * 18;
      const fg = ctx.createRadialGradient(focusX, lineY, 1, focusX, lineY, glowR);
      fg.addColorStop(0, formatRgba(anim.r, anim.g, anim.b, (dark ? 0.24 : 0.13) * anim.mist));
      fg.addColorStop(1, formatRgba(anim.r, anim.g, anim.b, 0));
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(focusX, lineY, glowR, 0, Math.PI * 2);
      ctx.fill();

      const moteCount = Math.round(anim.motes);
      for (let i = 0; i < moteCount; i += 1) {
        const m = motes[i];
        if (!reducedMotion) {
          m.life += dt * m.spd * (0.45 + anim.mist * 0.75);
          if (m.life >= 1) {
            m.life -= 1;
            m.u = Math.random() * Math.max(0.06, ratio);
          }
        }
        const easeLife = 1 - Math.pow(1 - m.life, 2);
        const px = zL + m.u * zW + m.driftX * easeLife;
        const py = lineY + m.dirY * m.spreadY * easeLife * (0.5 + anim.mist * 0.65);
        const edgeY = Math.min(1, Math.max(0, Math.min(py, height - py) / 10));
        const alpha = Math.sin(m.life * Math.PI) * edgeY * (dark ? 0.58 : 0.45) * anim.mist;
        if (alpha > 0.015) {
          ctx.fillStyle = formatRgba(anim.r, anim.g, anim.b, alpha);
          ctx.beginPath();
          ctx.arc(px, py, m.size, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  };

  const handleStopClick = (ev: Event): void => {
    ev.stopPropagation();
    const btn = ev.currentTarget as HTMLElement;
    const rawLevel = btn.getAttribute('data-level');
    if (!rawLevel) return;
    applySelection(reasoningLevelToIndex(rawLevel), false, true);
  };

  const handlePointerDown = (ev: PointerEvent): void => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest('.reasoning-scrub__stop')) return;
    ev.stopPropagation();
    dragging = true;
    moved = false;
    downX = ev.clientX;
    trackZone?.classList.add('is-dragging');
    try {
      trackZone?.setPointerCapture?.(ev.pointerId);
    // gate-degrade: 部分合成事件或虚拟 DOM 不支持 setPointerCapture，静默降级为普通拖拽
    } catch {}
    const ref = hairline ?? trackZone;
    if (!ref) return;
    const rect = ref.getBoundingClientRect();
    const next = computeScrubPosition(ev.clientX, rect.left, rect.width);
    pos = next.continuous;
    applySelection(next.nearestIndex, true, true);
  };

  const handlePointerMove = (ev: PointerEvent): void => {
    if (!dragging) return;
    if (!moved && Math.abs(ev.clientX - downX) < 3) return;
    moved = true;
    const ref = hairline ?? trackZone;
    if (!ref) return;
    const rect = ref.getBoundingClientRect();
    const next = computeScrubPosition(ev.clientX, rect.left, rect.width);
    pos = next.magnetic;
    if (next.nearestIndex !== targetIndex) {
      applySelection(next.nearestIndex, true, true);
    }
  };

  const finishPointerDrag = (ev: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    trackZone?.classList.remove('is-dragging');
    try {
      trackZone?.releasePointerCapture?.(ev.pointerId);
    // gate-degrade: 若指针捕获已由系统提前释放，忽略 releasePointerCapture 抛错
    } catch {}
    if (moved) {
      applySelection(Math.round(pos), false, true);
    }
  };

  const handleKeyDown = (ev: KeyboardEvent): void => {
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
      applySelection(0, false, true);
      return;
    }
    if (ev.key === 'End') {
      ev.preventDefault();
      ev.stopPropagation();
      applySelection(REASONING_SCRUB_MAX_INDEX, false, true);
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

  return {
    setLevel(level: string): void {
      applySelection(reasoningLevelToIndex(level), false, false);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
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
}
