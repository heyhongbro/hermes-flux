import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

test('R12-P2-1: mobile preview sorts directory rows by rendered top, verifies adjacency, probes shared boundary, and verifies form selected path after each click', () => {
  const mobileScenePath = path.join(REPO_ROOT, 'scripts/preview/scenes/mobile.mjs');
  const src = fs.readFileSync(mobileScenePath, 'utf8');

  const startIdx = src.indexOf("getByTestId('create-project-dialog')");
  const endIdx = src.indexOf("getByTestId('dir-picker-rename-input')");
  assert.ok(startIdx !== -1 && endIdx > startIdx, 'mobile.mjs must contain the create-project-dialog directory picker audit section');
  const block = src.slice(startIdx, endIdx);

  // 1. Queries both sibling directory rows and sorts by rendered rect.top into [upper, lower]
  assert.ok(
    block.includes("'/workspace/reports'") && block.includes("'/workspace/charts'"),
    'mobile.mjs must inspect both /workspace/reports and /workspace/charts rows',
  );
  assert.match(
    block,
    /\.sort\(\s*\(\s*a\s*,\s*b\s*\)\s*=>\s*a\.rect\.top\s*-\s*b\.rect\.top\s*\)/,
    'mobile.mjs must sort the two measured directory rows by rendered rect.top',
  );
  assert.match(
    block,
    /const\s*\[\s*upper\s*,\s*lower\s*\]/,
    'mobile.mjs must destructure sorted rows into [upper, lower]',
  );

  // 2. Explicitly asserts vertical adjacency, >= 44px height, horizontal gaps, and ::after content === none
  assert.match(
    block,
    /lower\.rect\.top\s*>=\s*upper\.rect\.bottom\s*-\s*1\s*&&\s*lower\.rect\.top\s*<=\s*upper\.rect\.bottom\s*\+\s*1/,
    'mobile.mjs must explicitly assert vertical adjacency between upper.rect.bottom and lower.rect.top',
  );
  assert.match(block, /upperRect\.height\s*<\s*44/, 'mobile.mjs must enforce upper row height >= 44px');
  assert.match(block, /lowerRect\.height\s*<\s*44/, 'mobile.mjs must enforce lower row height >= 44px');
  assert.match(block, /minGapExpToSel\s*<\s*7\.5/, 'mobile.mjs must preserve >= 7.5px horizontal gap between expand and select');
  assert.match(block, /minGapCrtToRen\s*<\s*7\.5/, 'mobile.mjs must preserve >= 7.5px horizontal gap between create and rename');
  assert.match(
    block,
    /getComputedStyle\([^)]*,\s*['"]::after['"]\)\.content/,
    'mobile.mjs must verify row buttons have no ::after overhang',
  );

  // 3. Computes the true shared boundary from sorted upper.rect.bottom and lower.rect.top
  assert.match(
    block,
    /upperEdgeY\s*=\s*Math\.floor\(\s*upper\.rect\.bottom\s*\)\s*-\s*1/,
    'mobile.mjs must compute upperEdgeY = Math.floor(upper.rect.bottom) - 1',
  );
  assert.match(
    block,
    /lowerEdgeY\s*=\s*Math\.ceil\(\s*lower\.rect\.top\s*\)\s*\+\s*1/,
    'mobile.mjs must compute lowerEdgeY = Math.ceil(lower.rect.top) + 1',
  );
  assert.ok(
    block.includes("upperPath !== '/workspace/charts'") && block.includes("lowerPath !== '/workspace/reports'"),
    'mobile.mjs must assert sorted order places /workspace/charts above /workspace/reports',
  );

  // 4. Probes document.elementsFromPoint at both shared-boundary coordinates with exclusive hit assertions
  assert.match(
    block,
    /document\.elementsFromPoint\(\s*centerX\s*,\s*upperEdgeY\s*\)/,
    'mobile.mjs must call document.elementsFromPoint(centerX, upperEdgeY)',
  );
  assert.match(
    block,
    /document\.elementsFromPoint\(\s*centerX\s*,\s*lowerEdgeY\s*\)/,
    'mobile.mjs must call document.elementsFromPoint(centerX, lowerEdgeY)',
  );
  assert.ok(
    block.includes('upperHit.includes(upper.el)') &&
      block.includes('upperHit.includes(lower.el)') &&
      block.includes('lowerHit.includes(lower.el)') &&
      block.includes('lowerHit.includes(upper.el)'),
    'mobile.mjs must assert exclusive upper/lower membership at both shared-boundary points',
  );

  // 5. Clicks both shared-boundary points and asserts the form selected path (#settings-project-path) updates to upper then lower
  assert.match(
    block,
    /page\.mouse\.click\(\s*twoRowAudit\.centerX\s*,\s*twoRowAudit\.upperEdgeY\s*\)/,
    'mobile.mjs must click (centerX, upperEdgeY)',
  );
  assert.match(
    block,
    /page\.mouse\.click\(\s*twoRowAudit\.centerX\s*,\s*twoRowAudit\.lowerEdgeY\s*\)/,
    'mobile.mjs must click (centerX, lowerEdgeY)',
  );
  const selectedPathChecks = block.match(/getElementById\(\s*['"]settings-project-path['"]\s*\)\?\.value\s*===\s*expected/g) || [];
  assert.equal(
    selectedPathChecks.length,
    2,
    'mobile.mjs must assert form input #settings-project-path value equals expected path after both shared-boundary clicks',
  );
  assert.ok(
    block.includes('twoRowAudit.upperPath') && block.includes('twoRowAudit.lowerPath'),
    'mobile.mjs must verify both upperPath and lowerPath against the form selected path input',
  );

  // 6. Keeps the reports rename step afterwards
  assert.ok(
    block.includes('await smoothClick(page, mobileRenameBtn);'),
    'mobile.mjs must preserve the reports rename step after the shared-boundary click assertions',
  );
});
