/**
 * 3D 点云活动指示器（3 套旗舰极细星尘动态装置）纯 CSS 关键帧生成器。
 *
 * 设计意图 (Why)：
 *   3 套 30×16px 宽幅极细点云装置（极光绸浪 / 霍普夫星环 / 莫比乌斯星带）全部使用
 *   预烘焙 3D 透视投影关键帧（纯 transform + opacity），1.08px 星尘粒子 + 强纵深透明度衰减，
 *   运行时零 JS 帧循环、零 <svg>、零硬编码色相，并自动计算带负 delay 共享轨道在壁钟 t=0
 *   的静态 3D 分布，保证减弱动效下仍完整成网。
 *
 * 防范的历史坑 (Pitfall)：
 *   1. `torus-mesh` / `mobius-band` 同一环面上的粒子共享同一条关键帧、仅以负 `animation-delay` 错开相位；
 *      若静态回退位置一律用 t=0，关闭动效时会坍缩叠成 2~4 颗点！必须按 `t0 = ((-delay/dur) % 1 + 1) % 1` 采样静态坐标；
 *   2. 每条 `animation: ... infinite;` 声明必须附带 `gate-perf-allow` 注释，确保通过静态性能门禁。
 *
 * 约束与规则 (Rules)：
 *   - 幂等写入 `packages/ui/src/styles/conversation.css` 内的 GENERATED POINT-CLOUD 起止标记之间；
 *   - 粒子数量与类名 `.flux-pc-<code>-<i>` 必须与 `tokens/activityIndicator.ts` POINT_CLOUD_SPECS 1:1 一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const CONVERSATION_CSS = path.join(REPO_ROOT, 'packages/ui/src/styles/conversation.css');

const BEGIN_MARKER = '/* BEGIN GENERATED POINT-CLOUD INDICATORS (scripts/generate-point-cloud-css.mjs) */';
const END_MARKER = '/* END GENERATED POINT-CLOUD INDICATORS */';

const TAU = Math.PI * 2;
const fmt = (n) => {
  const s = n.toFixed(2).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};
const fmtDur = (n) => {
  const s = n.toFixed(3).replace(/\.?0+$/, '');
  return (s === '-0' ? '0' : s) + 's';
};

function rotX(p, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
}
function rotY(p, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
}
function rotZ(p, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
}

function projectPoint(p, cx, cy, focal, rMax, sizeBoost = 1, alphaBoost = 1) {
  const depth = focal / (focal - p[2]);
  const x = cx + p[0] * depth;
  const y = cy + p[1] * depth;
  const zn = Math.max(0, Math.min(1, (p[2] + rMax) / (2 * rMax)));
  const scale = (0.48 + 0.68 * zn) * sizeBoost;
  const opacity = Math.min(1, (0.07 + 0.93 * Math.pow(zn, 1.78)) * alphaBoost);
  return { x, y, scale, opacity };
}

function formatTransform(pr) {
  return `transform: translate3d(${fmt(pr.x)}px, ${fmt(pr.y)}px, 0) scale(${fmt(pr.scale)}); opacity: ${fmt(pr.opacity)};`;
}

function buildKeyframeBlock(name, steps, cx, cy, focal, rMax, pointAt, styleAt) {
  const frames = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const pct = fmt(t * 100);
    const mod = styleAt ? styleAt(t) : null;
    const pr = projectPoint(pointAt(t), cx, cy, focal, rMax, mod?.sizeBoost ?? 1, mod?.alphaBoost ?? 1);
    frames.push(`${pct}% { ${formatTransform(pr)} }`);
  }
  return `@keyframes ${name} {\n  ${frames.join('\n  ')}\n}`;
}

function buildVariants() {
  const sections = [];

  const registerVariant = (header, code, builder) => {
    const tracks = new Map();
    const dotRules = [];
    let dotIdx = 0;
    const addDot = ({ kf, steps, cx, cy, focal, rMax, dur, delay, pointAt, styleAt }) => {
      if (!tracks.has(kf)) {
        tracks.set(kf, {
          kf,
          css: buildKeyframeBlock(kf, steps, cx, cy, focal, rMax, pointAt, styleAt),
          pointAt,
          styleAt,
          cx,
          cy,
          focal,
          rMax,
        });
      }
      const tr = tracks.get(kf);
      const t0 = ((delay === 0 ? 0 : (-delay / dur) % 1) + 1) % 1;
      const mod0 = tr.styleAt ? tr.styleAt(t0) : null;
      const pr0 = projectPoint(
        tr.pointAt(t0),
        tr.cx,
        tr.cy,
        tr.focal,
        tr.rMax,
        mod0?.sizeBoost ?? 1,
        mod0?.alphaBoost ?? 1,
      );
      dotRules.push(
        `.flux-pc-${code}-${dotIdx} { ${formatTransform(pr0)} animation: ${kf} ${fmtDur(dur)} linear ${fmtDur(delay)} infinite; } /* gate-perf-allow: 3D点云纯合成层 */`,
      );
      dotIdx += 1;
    };

    builder(addDot);
    sections.push(
      `/* ${header} */\n${dotRules.join('\n')}\n${[...tracks.values()].map((t) => t.css).join('\n')}`,
    );
  };

  // J. surf-ribbon (wide 30x16, 72 fine dots)
  registerVariant('J. surf-ribbon（极光绸浪 · 30x16 · 72 细点）', 'j', (addDot) => {
    const dur = 6.2;
    let idx = 0;
    for (let ix = 0; ix < 12; ix++) {
      const u = -1 + (2 * ix) / 11;
      const endTaper = 0.24 + 0.76 * Math.pow(Math.sin((Math.PI * (ix + 0.5)) / 12), 0.72);
      for (let iv = 0; iv < 6; iv++) {
        const v = -1 + (2 * iv) / 5;
        const sizeBoost = 0.88 + 0.18 * Math.cos(v * 1.05);
        const alphaBoost = 0.56 + 0.44 * Math.cos(v * 1.05);
        addDot({
          kf: `fluxPcJ${idx++}`,
          steps: 20,
          cx: 15,
          cy: 8,
          focal: 46,
          rMax: 7.6,
          dur,
          delay: 0,
          styleAt: () => ({ sizeBoost, alphaBoost }),
          pointAt: (t) => {
            const phase = t * TAU;
            const wave1 = 1.95 * Math.sin(u * 2.7 - phase * 2 + v * 0.55);
            const wave2 = 0.68 * Math.cos(u * 4.1 + phase - v * 0.75);
            const twist = u * 1.15 + 0.38 * Math.sin(phase - u * 1.6);
            const halfW = 4.45 * endTaper;
            let p = [
              u * 11.6,
              v * halfW * Math.cos(twist) + 1.12 * wave1 + 0.42 * wave2,
              v * halfW * Math.sin(twist) + 0.45 * wave1 + 0.25 * wave2,
            ];
            p = rotX(p, 0.36 + 0.12 * Math.sin(phase));
            p = rotY(p, 0.24 * Math.cos(phase));
            p = rotZ(p, -0.06 + 0.06 * Math.sin(phase));
            return p;
          },
        });
      }
    }
  });

  // B. torus-mesh (wide 30x16, 72 fine dots across 6 shared tracks)
  registerVariant('B. torus-mesh（霍普夫星环 · 30x16 · 72 细点 · 6 轨）', 'b', (addDot) => {
    const R = 7.2, r = 2.65, dur = 6.8;
    for (let b = 0; b < 6; b++) {
      const vOffset = (b * TAU) / 6;
      const pointAt = (t) => {
        const u = t * TAU;
        const v = vOffset + t * TAU * 2;
        let p = [
          (R + r * Math.cos(v)) * Math.cos(u),
          (R + r * Math.cos(v)) * Math.sin(u),
          r * Math.sin(v),
        ];
        p = rotX(p, 1.18);
        p = rotY(p, 0.24);
        p = rotZ(p, -0.16);
        return p;
      };
      const styleAt = (t) => ({ alphaBoost: 0.80 + 0.20 * Math.cos(vOffset + t * TAU * 2) });
      for (let k = 0; k < 12; k++) {
        addDot({
          kf: `fluxPcB${b}`,
          steps: 36,
          cx: 15,
          cy: 8,
          focal: 46,
          rMax: 8.6,
          dur,
          delay: -(k / 12) * dur,
          pointAt,
          styleAt,
        });
      }
    }
  });

  // E. mobius-band (wide 30x16, 72 fine dots across 3 shared tracks)
  registerVariant('E. mobius-band（莫比乌斯星带 · 30x16 · 72 细点 · 3 轨）', 'e', (addDot) => {
    const Rx = 8.8, Ry = 5.4, W = 2.65, twistPhase = 0.55;
    const durEdge = 8.4, durMid = 4.2;
    const mobiusPoint = (u, w) => {
      const h = u / 2 + twistPhase;
      let p = [
        (Rx + w * Math.cos(h)) * Math.cos(u),
        (Ry + w * Math.cos(h)) * Math.sin(u),
        w * Math.sin(h),
      ];
      p = rotX(p, 1.05);
      p = rotY(p, 0.28);
      p = rotZ(p, -0.14);
      return p;
    };

    const edgePointAt = (t) => mobiusPoint(t * TAU * 2, W);
    for (let k = 0; k < 32; k++) {
      addDot({
        kf: 'fluxPcEEdge',
        steps: 40,
        cx: 15,
        cy: 8,
        focal: 46,
        rMax: 8.8,
        dur: durEdge,
        delay: -(k / 32) * durEdge,
        pointAt: edgePointAt,
        styleAt: () => ({ sizeBoost: 1.02, alphaBoost: 1.0 }),
      });
    }

    const innerPointAt = (t) => mobiusPoint(t * TAU * 2, W * 0.5);
    for (let k = 0; k < 24; k++) {
      addDot({
        kf: 'fluxPcEInner',
        steps: 40,
        cx: 15,
        cy: 8,
        focal: 46,
        rMax: 8.8,
        dur: durEdge,
        delay: -((k + 0.5) / 24) * durEdge,
        pointAt: innerPointAt,
        styleAt: () => ({ sizeBoost: 0.88, alphaBoost: 0.70 }),
      });
    }

    const midPointAt = (t) => mobiusPoint(t * TAU, 0);
    for (let k = 0; k < 16; k++) {
      addDot({
        kf: 'fluxPcEMid',
        steps: 24,
        cx: 15,
        cy: 8,
        focal: 46,
        rMax: 8.8,
        dur: durMid,
        delay: -(k / 16) * durMid,
        pointAt: midPointAt,
        styleAt: () => ({ sizeBoost: 0.80, alphaBoost: 0.52 }),
      });
    }
  });

  return sections.join('\n\n');
}

export function generatePointCloudBlock() {
  const baseCss = [
    '.flux-pc-canvas { position: relative; display: inline-block; flex-shrink: 0; pointer-events: none; }',
    '.flux-pc-canvas--wide { width: 30px; height: 16px; }',
    '.flux-pc-dot { position: absolute; left: 0; top: 0; width: 1.08px; height: 1.08px; margin-left: -0.54px; margin-top: -0.54px; border-radius: var(--radius-pill, 9999px); background: var(--flux-activity-ink); will-change: transform, opacity; pointer-events: none; }',
    '.flux-pc-done { position: relative; width: 18px; height: 16px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }',
    '.flux-pc-done-ring { width: 11px; height: 11px; border-radius: var(--radius-pill, 9999px); border: 1.2px solid var(--flux-activity-ink-done); background: var(--flux-activity-ink-soft); display: flex; align-items: center; justify-content: center; }',
    '.flux-pc-done-tick { width: 5px; height: 2.8px; border-left: 1.35px solid var(--flux-activity-ink-done); border-bottom: 1.35px solid var(--flux-activity-ink-done); transform: rotate(-45deg) translate(0.35px, -0.35px); }',
    '.flux-pc-done-spark { position: absolute; width: 1.6px; height: 1.6px; border-radius: var(--radius-pill, 9999px); background: var(--flux-activity-ink-done); opacity: 0.65; pointer-events: none; }',
    '.flux-pc-done-spark--a { left: 50%; top: 0.5px; margin-left: -0.8px; }',
    '.flux-pc-done-spark--b { right: 1px; bottom: 2px; }',
    '.flux-pc-done-spark--c { left: 1px; bottom: 2px; }',
    '.flux-cloud-indicator--unread[data-transition="just-completed"] .flux-pc-done-ring { animation: fluxCloudCheckArrive 460ms var(--ease-spring) 1 both; }',
    '.flux-cloud-indicator--unread[data-transition="just-completed"] .flux-pc-done-spark { animation: fluxPcSparkSettle 460ms var(--ease-spring) 1 both; }',
    '@keyframes fluxPcSparkSettle { 0% { opacity: 0.15; transform: scale(0.4); } 100% { opacity: 0.65; transform: scale(1); } }',
  ].join('\n');

  return `${BEGIN_MARKER}\n${baseCss}\n\n${buildVariants()}\n${END_MARKER}`;
}

function main() {
  const src = fs.readFileSync(CONVERSATION_CSS, 'utf8');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const block = generatePointCloudBlock().replace(/\r?\n/g, eol);

  const beginIdx = src.indexOf(BEGIN_MARKER);
  const endIdx = src.indexOf(END_MARKER);
  let next;
  if (beginIdx !== -1 && endIdx !== -1 && endIdx > beginIdx) {
    next = src.slice(0, beginIdx) + block + src.slice(endIdx + END_MARKER.length);
  } else {
    const anchor = '/* 全变体页面隐藏节能与无障碍降级统一挂接 */';
    const anchorIdx = src.indexOf(anchor);
    if (anchorIdx === -1) {
      throw new Error(`未找到锚点注释: ${anchor}`);
    }
    next = src.slice(0, anchorIdx) + block + eol + eol + src.slice(anchorIdx);
  }

  if (next !== src) {
    fs.writeFileSync(CONVERSATION_CSS, next, 'utf8');
    console.log(`Updated ${path.relative(REPO_ROOT, CONVERSATION_CSS)} (${Buffer.byteLength(block, 'utf8')} bytes generated)`);
  } else {
    console.log('No changes needed (already up to date)');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(HERE, 'generate-point-cloud-css.mjs')) {
  main();
}
