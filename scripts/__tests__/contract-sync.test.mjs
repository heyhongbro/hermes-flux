/**
 * scripts/contract/sync.mjs 解析器与零漏键回归测试
 * (scripts/__tests__/contract-sync.test.mjs)
 *
 * 覆盖两类历史正则缺陷：
 * 1. 未加引号的属性名（ping / error / notice / reaction）；
 * 2. 泛型/非单词值类型（'voice.interrupted': Record<string, never>）。
 * 同时验证 v1.0.7 (271 / 62 / 82) 与 v1.1.2 (277 / 67 / 83) 零漏键。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONTRACT_EVENTS,
  CONTRACT_METHODS,
  CONTRACT_SOURCE,
} from '../../packages/core/dist/rpc/contracts/contractTable.generated.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const CONTRACT_FILE = path.join(REPO_ROOT, 'packages/core/src/rpc/contracts/gateway-contract.generated.ts');

function countRawInterfaceEntries(text, interfaceName) {
  const normalized = text.replace(/\r\n/g, '\n');
  const start = normalized.indexOf(`export interface ${interfaceName} {`);
  assert.ok(start >= 0, `missing interface ${interfaceName}`);
  const bodyStart = normalized.indexOf('{', start) + 1;
  const closeIdx = normalized.indexOf('\n}', bodyStart);
  assert.ok(closeIdx > bodyStart, `unterminated interface ${interfaceName}`);
  const body = normalized.slice(bodyStart, closeIdx);
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//') && !line.startsWith('/*') && !line.startsWith('*'))
    .length;
}

function buildSyntheticV107Contract() {
  const classicLines = ['  ping: { params: PingParams; result: PingResult }'];
  for (let i = 1; i < 271; i += 1) {
    classicLines.push(`  'classic.m${i}': { params: EmptyParams; result: OkResult }`);
  }
  const canonicalLines = [];
  for (let i = 0; i < 62; i += 1) {
    canonicalLines.push(`  'canonical.m${i}': { params: EmptyParams; result: OkResult }`);
  }
  const eventLines = [
    '  error: ErrorPayload',
    '  notice: NoticePayload',
    '  reaction: ReactionPayload',
    "  'voice.interrupted': Record<string, never>",
  ];
  for (let i = 4; i < 82; i += 1) {
    eventLines.push(`  'event.e${i}': GenericPayload`);
  }
  return [
    'export interface EmptyParams {}',
    'export interface OkResult {\r\n  ok: boolean\r\n}',
    'export type PingParams = Record<string, never>',
    'export interface PingResult {\r\n  pong: boolean\r\n}',
    'export interface ErrorPayload {\r\n  message: string\r\n}',
    'export interface NoticePayload {\r\n  text: string\r\n}',
    'export interface ReactionPayload {\r\n  emoji: string\r\n}',
    'export interface GenericPayload {\r\n  seq: number\r\n}',
    `export interface RpcMethods {\r\n${classicLines.join('\r\n')}\r\n}`,
    `export interface CanonicalRpcMethods {\r\n${canonicalLines.join('\r\n')}\r\n}`,
    `export interface BackendGatewayEventMap {\r\n${eventLines.join('\r\n')}\r\n}`,
  ].join('\r\n');
}

test('contractTable.generated.ts includes all unquoted keys and generic-value events at v1.1.2 (277 / 67 / 83)', () => {
  assert.ok(CONTRACT_METHODS['ping'], 'ping must not be dropped from CONTRACT_METHODS');
  assert.equal(CONTRACT_METHODS['ping'].paramsType, 'PingParams');
  assert.equal(CONTRACT_METHODS['ping'].resultType, 'PingResult');
  assert.deepEqual(CONTRACT_METHODS['ping'].result, ['pong']);

  for (const name of ['error', 'notice', 'reaction', 'voice.interrupted', 'provider.auth.changed']) {
    assert.ok(CONTRACT_EVENTS[name], `${name} must not be dropped from CONTRACT_EVENTS`);
  }
  assert.equal(CONTRACT_EVENTS['voice.interrupted'].payloadType, 'Record<string, never>');
  assert.deepEqual(CONTRACT_EVENTS['voice.interrupted'].payload, []);
  assert.equal(CONTRACT_SOURCE.eventCount, 83);
});

test('sync.mjs parser extracts zero dropped keys for both v1.0.7 (271 / 62 / 82) and v1.1.2 (277 / 67 / 83)', async () => {
  const syncMod = await import('../contract/sync.mjs');
  assert.equal(typeof syncMod.parseMethodInterface, 'function');
  assert.equal(typeof syncMod.parseMethodRegistry, 'function');
  assert.equal(typeof syncMod.parseEventRegistry, 'function');
  assert.equal(typeof syncMod.parseInterfaces, 'function');

  // 1. v1.0.7 synthetic contract (CRLF) -> exact 271 / 62 / 82
  const v107Text = buildSyntheticV107Contract();
  const v107Classic = syncMod.parseMethodInterface(v107Text, 'RpcMethods');
  const v107Canonical = syncMod.parseMethodInterface(v107Text, 'CanonicalRpcMethods');
  const v107Events = syncMod.parseEventRegistry(v107Text);
  assert.equal(v107Classic.size, 271);
  assert.equal(v107Canonical.size, 62);
  assert.equal(v107Events.size, 82);
  assert.deepEqual(v107Classic.get('ping'), { paramsType: 'PingParams', resultType: 'PingResult' });
  assert.equal(v107Events.get('error'), 'ErrorPayload');
  assert.equal(v107Events.get('notice'), 'NoticePayload');
  assert.equal(v107Events.get('reaction'), 'ReactionPayload');
  assert.equal(v107Events.get('voice.interrupted'), 'Record<string, never>');

  // 2. Real synced v1.1.2 contract -> exact 277 / 67 / 83 with zero dropped lines
  const v112Text = fs.readFileSync(CONTRACT_FILE, 'utf8');
  const rawClassicCount = countRawInterfaceEntries(v112Text, 'RpcMethods');
  const rawCanonicalCount = countRawInterfaceEntries(v112Text, 'CanonicalRpcMethods');
  const rawEventCount = countRawInterfaceEntries(v112Text, 'BackendGatewayEventMap');
  assert.equal(rawClassicCount, 277);
  assert.equal(rawCanonicalCount, 67);
  assert.equal(rawEventCount, 83);

  const parsedClassic = syncMod.parseMethodInterface(v112Text, 'RpcMethods');
  const parsedCanonical = syncMod.parseMethodInterface(v112Text, 'CanonicalRpcMethods');
  const parsedMerged = syncMod.parseMethodRegistry(v112Text);
  const parsedEvents = syncMod.parseEventRegistry(v112Text);

  assert.equal(parsedClassic.size, 277);
  assert.equal(parsedCanonical.size, 67);
  assert.equal(parsedEvents.size, 83);
  assert.equal(parsedMerged.size, new Set([...parsedClassic.keys(), ...parsedCanonical.keys()]).size);
  assert.equal(parsedClassic.has('ping'), true);
  assert.equal(parsedEvents.get('voice.interrupted'), 'Record<string, never>');
  assert.equal(parsedEvents.has('provider.auth.changed'), true);
});
