import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ALLOWED_TYPES,
  MAX_HEADER_LENGTH,
  cleanCommitMessage,
  validateCommitMessage,
  verifyCommitRange,
} from '../gates/verify-commit-msg.mjs';

test('verify-commit-msg accepts all allowed conventional commit types and scopes', () => {
  for (const type of ALLOWED_TYPES) {
    assert.equal(validateCommitMessage(`${type}: valid summary line`).ok, true);
    assert.equal(validateCommitMessage(`${type}(core): valid scoped summary`).ok, true);
    assert.equal(validateCommitMessage(`${type}(ci,tests): multi-scope summary`).ok, true);
    assert.equal(validateCommitMessage(`${type}(relay)!: breaking change summary`).ok, true);
  }
});

test('verify-commit-msg accepts git auto-generated merge, revert, and fixup headers', () => {
  assert.equal(validateCommitMessage('Merge branch \'main\' into feat/relay').ok, true);
  assert.equal(validateCommitMessage('Revert "feat: temporary experiment"').ok, true);
  assert.equal(validateCommitMessage('fixup! feat(ui): initial commit').ok, true);
  assert.equal(validateCommitMessage('squash! fix(core): patch edge case').ok, true);
});

test('verify-commit-msg strips comments and git scissors before validating', () => {
  const raw = [
    '# Please enter the commit message',
    'fix(ci): prevent stale workflow trigger',
    '',
    'Detailed explanation line.',
    '# ------------------------ >8 ------------------------',
    'Everything below scissors should be ignored even without formatting.',
  ].join('\n');
  assert.equal(cleanCommitMessage(raw), 'fix(ci): prevent stale workflow trigger\n\nDetailed explanation line.');
  assert.equal(validateCommitMessage(raw).ok, true);
});

test('verify-commit-msg rejects malformed types, scopes, subjects, punctuation, and body separation', () => {
  assert.equal(validateCommitMessage('').ok, false);
  assert.equal(validateCommitMessage('update something quickly').ok, false);
  assert.equal(validateCommitMessage('Feat(ui): uppercase type').ok, false);
  assert.equal(validateCommitMessage('update(ui): unsupported type').ok, false);
  assert.equal(validateCommitMessage('fix(UI): uppercase scope').ok, false);
  assert.equal(validateCommitMessage('fix(ci tests): space in scope').ok, false);
  assert.equal(validateCommitMessage('fix:missing space after colon').ok, false);
  assert.equal(validateCommitMessage('fix: ab').ok, false);
  assert.equal(validateCommitMessage('fix: trailing period.').ok, false);
  assert.equal(validateCommitMessage('fix: 中文句号结尾。').ok, false);
  assert.equal(validateCommitMessage(`fix(ci): ${'a'.repeat(MAX_HEADER_LENGTH)}`).ok, false);
  assert.equal(validateCommitMessage('feat(ui): valid header\nbody without blank line').ok, false);
});

test('verify-commit-msg CLI --file validates temp commit file cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-msg-gate-'));
  const msgPath = path.join(tmpDir, 'COMMIT_EDITMSG');
  try {
    fs.writeFileSync(msgPath, 'chore(hooks): wire commit-msg conventional check\n', 'utf8');
    const out = execFileSync(process.execPath, ['scripts/gates/verify-commit-msg.mjs', '--file', msgPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    assert.match(out, /Commit message 规范通过/);

    fs.writeFileSync(msgPath, 'bad commit msg\n', 'utf8');
    assert.throws(
      () =>
        execFileSync(process.execPath, ['scripts/gates/verify-commit-msg.mjs', '--file', msgPath], {
          cwd: process.cwd(),
          stdio: 'pipe',
        }),
      /Command failed/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('verify-commit-msg CLI --message and verifyCommitRange validate commits and git history', () => {
  const passOut = execFileSync(
    process.execPath,
    ['scripts/gates/verify-commit-msg.mjs', '--message', 'docs(ci): document commit rule'],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  assert.match(passOut, /Commit message 规范通过/);

  assert.throws(
    () =>
      execFileSync(process.execPath, ['scripts/gates/verify-commit-msg.mjs', '--message', 'wip broken'], {
        cwd: process.cwd(),
        stdio: 'pipe',
      }),
    /Command failed/,
  );

  const rangeRes = verifyCommitRange('HEAD~1..HEAD', { cwd: process.cwd() });
  assert.ok(rangeRes.total >= 0);
  assert.deepEqual(rangeRes.failures, []);
});
