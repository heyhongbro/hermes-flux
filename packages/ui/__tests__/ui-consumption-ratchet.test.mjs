/**
 * Design System 2.0 生产消费棘轮守卫（防僵尸原语/模式）。
 *
 * 【为什么需要】历史上 GatewayScope / GatewayResources 仅被 Gallery 与单测引用、
 *   生产 0 消费，长期留在公共导出面误导开发者；ListRow / Stat / Toolbar 也长期仅在
 *   Gallery 中展示。仅检查“是否有任意文件 import”会把 Gallery 当成生产消费。
 * 【本探针怎么守】
 *   1. 排除 Gallery.tsx、原语/模式自身、barrel(index.ts) 与测试后统计真实生产消费者；
 *   2. patterns/*.tsx 零容忍：每一个模式组件都必须至少有 1 个生产消费者；
 *   3. primitives/*.tsx 允许列表冻结为当前 3 个历史仅 Gallery 展示的原语（只减不增），
 *      禁止任何新增原语落入「仅 Gallery/测试引用、生产 0 消费」状态；
 *   4. 已退场的 GatewayScope / GatewayResources 不得复活。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const UI_SRC = path.join(REPO_ROOT, 'packages/ui/src');
const PRIMITIVES_DIR = path.join(UI_SRC, 'components-react/primitives');
const PATTERNS_DIR = path.join(UI_SRC, 'components-react/patterns');

/** 仅允许收缩的历史仅 Gallery 展示原语清单（严禁扩张）。 */
const LEGACY_GALLERY_ONLY_PRIMITIVES = ['ListRow', 'Stat', 'Toolbar'];

function collectProductionFiles() {
  const files = [];
  const roots = [
    path.join(REPO_ROOT, 'packages/ui/src'),
    path.join(REPO_ROOT, 'packages/desktop/src'),
    path.join(REPO_ROOT, 'packages/mobile/src'),
  ];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'i18n' || entry.name === 'node_modules' || entry.name === 'dist') continue;
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
      const rel = path.relative(REPO_ROOT, full).split(path.sep).join('/');
      if (
        rel === 'packages/ui/src/index.ts' ||
        rel === 'packages/ui/src/components-react/primitives/index.ts' ||
        rel === 'packages/ui/src/components-react/patterns/index.ts' ||
        rel === 'packages/ui/src/components-react/gallery/Gallery.tsx' ||
        rel === 'packages/ui/src/components-react/gallery/entry.tsx'
      ) {
        continue;
      }
      files.push({ rel, src: fs.readFileSync(full, 'utf8') });
    }
  };
  for (const r of roots) walk(r);
  return files;
}

test('primitives 生产消费棘轮：仅 Gallery 展示的原语集合只减不增', () => {
  const files = collectProductionFiles();
  const primitiveNames = fs
    .readdirSync(PRIMITIVES_DIR)
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => f.replace(/\.tsx$/, ''))
    .sort();

  const zeroProd = [];
  for (const name of primitiveNames) {
    const selfRel = `packages/ui/src/components-react/primitives/${name}.tsx`;
    const localRe = new RegExp(`(?:primitives/${name}\\.js|\\./${name}\\.js)`);
    const barrelRe = new RegExp(`\\b${name}\\b[^;]*from\\s+['"]@hermes-flux/ui['"]`);
    const consumers = files.filter(
      (f) =>
        f.rel !== selfRel &&
        !f.rel.startsWith('packages/ui/src/components-react/primitives/') &&
        (localRe.test(f.src) || barrelRe.test(f.src)),
    );
    if (consumers.length === 0) zeroProd.push(name);
  }

  assert.deepEqual(
    zeroProd,
    LEGACY_GALLERY_ONLY_PRIMITIVES,
    `生产 0 消费原语集合漂移（期望 ${LEGACY_GALLERY_ONLY_PRIMITIVES.join(', ')}，实际 ${zeroProd.join(', ')}）；禁止新增仅 Gallery 展示的僵尸原语，若有原语接入生产请同步收缩清单`,
  );
});

test('patterns 生产消费棘轮：禁止任何仅 Gallery/测试引用的僵尸模式', () => {
  const files = collectProductionFiles();
  const patternNames = fs
    .readdirSync(PATTERNS_DIR)
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => f.replace(/\.tsx$/, ''))
    .sort();

  const zombies = [];
  for (const name of patternNames) {
    const selfRel = `packages/ui/src/components-react/patterns/${name}.tsx`;
    const localRe = new RegExp(`(?:patterns/${name}\\.js|\\./${name}\\.js)`);
    const barrelRe = new RegExp(`\\b${name}\\b[^;]*from\\s+['"]@hermes-flux/ui['"]`);
    const consumers = files.filter((f) => f.rel !== selfRel && (localRe.test(f.src) || barrelRe.test(f.src)));
    if (consumers.length === 0) zombies.push(name);
  }

  assert.deepEqual(
    zombies,
    [],
    `发现生产 0 消费的僵尸模式组件：${zombies.join(', ')}；patterns/ 仅收跨页真实复用的结构组件`,
  );
});

test('已退场的 GatewayScope / GatewayResources 不得复活', () => {
  assert.equal(
    fs.existsSync(path.join(PATTERNS_DIR, 'GatewayScope.tsx')),
    false,
    'GatewayScope.tsx 已由 GatewaySwitcher + GatewayScopeGuard 取代，禁止复活',
  );
  const patternsIndex = fs.readFileSync(path.join(PATTERNS_DIR, 'index.ts'), 'utf8');
  assert.doesNotMatch(patternsIndex, /GatewayScope/);
});
