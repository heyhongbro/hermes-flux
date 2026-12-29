/**
 * Subtask 1B Round 19 Core Login Response Validation regression tests (`R18-P2-2`) —
 * Verifies `verifyCompletedLoginResponse` rejects Capacitor Android's double-serialized
 * malformed JSON fallback strings (e.g. `"{\"ok\":"` produced when Android `HttpRequestHandler.parseJSON`
 * catches `JSONException` and `native-bridge.js` runs `JSON.stringify(nativeResponse.data)`) as well as
 * non-object JSON primitives, while preserving empty JSON 200 (both direct `""` and Android `'""'`),
 * HTTP 204 No Content, valid JSON objects, and plain-text / headerless success responses.
 * (packages/core/__tests__/gateway/compat-1b-round19-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { verifyCompletedLoginResponse } from '../../dist/index.js';

test('R18-P2-2 (Core): verifyCompletedLoginResponse rejects Android double-serialized malformed JSON and non-object JSON primitives while preserving empty, 204, valid JSON object, and text/plain responses', async () => {
  const jsonHeaders = { 'content-type': 'application/json; charset=utf-8' };

  // 1. Android CapacitorHttp double-serialized malformed JSON strings MUST be rejected
  const malformedPayloads = [
    JSON.stringify('{"ok":'),
    JSON.stringify('{"ok":true}trailing'),
    JSON.stringify('not valid json'),
    '{"ok":',
    'null',
    'true',
    'false',
    '123',
    '[]',
    '"error"',
  ];

  for (const body of malformedPayloads) {
    const res = new Response(body, { status: 200, headers: jsonHeaders });
    const outcome = await verifyCompletedLoginResponse(res, 15);
    assert.equal(
      outcome.ok,
      false,
      `verifyCompletedLoginResponse must reject application/json login body: ${body}`,
    );
    assert.equal(outcome.result.ok, false);
  }

  // 2. Legitimate success controls MUST still pass
  const validControls = [
    { label: 'Android empty JSON 200 (JSON.stringify(""))', res: new Response(JSON.stringify(''), { status: 200, headers: jsonHeaders }) },
    { label: 'Direct empty JSON 200', res: new Response('', { status: 200, headers: jsonHeaders }) },
    { label: 'Direct whitespace JSON 200', res: new Response('   \n  ', { status: 200, headers: jsonHeaders }) },
    { label: 'HTTP 204 No Content', res: new Response(null, { status: 204, headers: jsonHeaders }) },
    { label: 'Valid JSON object', res: new Response(JSON.stringify({ ok: true, user: 'alice' }), { status: 200, headers: jsonHeaders }) },
    { label: 'text/plain 200', res: new Response('OK', { status: 200, headers: { 'content-type': 'text/plain' } }) },
    { label: 'No content-type 200', res: new Response('OK', { status: 200 }) },
  ];

  for (const { label, res } of validControls) {
    const outcome = await verifyCompletedLoginResponse(res, 15);
    assert.equal(outcome.ok, true, `control must succeed: ${label}`);
  }
});
