#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createValidDeliverablePng } from './wan-shaper-proxy.mjs';

const targetDir = path.resolve(process.argv[2] || '/tmp/hermes-e2e-data');
const mockBaseUrl = (process.argv[3] || 'http://127.0.0.1:18080/v1').replace(/\/+$/, '');
const mockModel = process.argv[4] || 'l3-mock-model';
const mockApiKey = process.argv[5] || 'sk-l3-mock-key';

fs.mkdirSync(targetDir, { recursive: true });

const configYaml = [
  'model:',
  `  default: "${mockModel}"`,
  '  provider: "l3-mock"',
  `  base_url: "${mockBaseUrl}"`,
  '',
  'providers:',
  '  l3-mock:',
  `    base_url: "${mockBaseUrl}"`,
  `    api_key: "${mockApiKey}"`,
  '    api_mode: "chat_completions"',
  '    models:',
  `      ${mockModel}: {}`,
  '',
].join('\n');

const envFile = [
  `OPENAI_API_KEY=${mockApiKey}`,
  `OPENAI_BASE_URL=${mockBaseUrl}`,
  '',
].join('\n');

fs.writeFileSync(path.join(targetDir, 'config.yaml'), configYaml, 'utf8');
fs.writeFileSync(path.join(targetDir, '.env'), envFile, 'utf8');
const pngBuf = createValidDeliverablePng(524_288);
for (const rel of ['deliverables', 'workspace/deliverables']) {
  const dir = path.join(targetDir, rel);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'e2e-deliverable-512k.png'), pngBuf);
}

// Seed real workspace directory with Markdown + nested files + real git repo for @file and /diff E2E
const workspaceDir = path.join(targetDir, 'workspace');
const workspaceSrcDir = path.join(workspaceDir, 'src');
fs.mkdirSync(workspaceSrcDir, { recursive: true });
const readmePath = path.join(workspaceDir, 'README-e2e.md');
const alphaPath = path.join(workspaceSrcDir, 'alpha-notes.txt');
fs.writeFileSync(readmePath, '# Hermes Flux Real Gateway E2E Workspace\n\nInitial line for git diff verification.\n', 'utf8');
fs.writeFileSync(alphaPath, 'alpha workspace fixture content for @src/ mention test\n', 'utf8');

if (!fs.existsSync(path.join(workspaceDir, '.git'))) {
  const runGit = (args) =>
    spawnSync('git', args, {
      cwd: workspaceDir,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const initRes = runGit(['init']);
  if (initRes.status === 0) {
    runGit(['config', 'user.email', 'e2e@hermes-flux.local']);
    runGit(['config', 'user.name', 'Hermes E2E']);
    runGit(['add', '.']);
    runGit(['-c', 'commit.gpgsign=false', 'commit', '-m', 'Initial E2E workspace commit']);
  }
}
fs.appendFileSync(readmePath, 'Unstaged modification line for real /diff verification.\n', 'utf8');

// Seed a real Hermes skill with a unique marker to verify real slash skill discovery & command.dispatch
const skillDir = path.join(targetDir, 'skills', 'e2e-echo-skill');
fs.mkdirSync(skillDir, { recursive: true });
const skillMd = [
  '---',
  'name: e2e-echo-skill',
  'description: Deterministic E2E echo skill for real-gateway verification',
  '---',
  '',
  '# E2E Echo Skill',
  '',
  'Always include marker SKILL_MARKER_E2E_ECHO_9421 when answering requests invoked via this skill.',
  '',
].join('\n');
fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillMd, 'utf8');

console.log(`[prepare-real-gateway-config] Wrote config.yaml, .env, ${pngBuf.length}B deliverable PNG, workspace/, and skills/e2e-echo-skill into ${targetDir}`);
