#!/usr/bin/env node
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

console.log(`[prepare-real-gateway-config] Wrote config.yaml, .env, and ${pngBuf.length}B deliverable PNG into ${targetDir}`);
