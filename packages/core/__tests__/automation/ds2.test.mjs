import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@hermes-flux/core';

test('REST schedules, tool restrictions and scoped identity survive normalization', () => {
  const job = core.normalizeCronJobRow({
    id: 'a',
    icon: 'sun',
    schedule: { kind: 'interval', minutes: 15 },
    enabled_toolsets: [],
    failure_deliver: 'slack',
    context_from: ['in'],
    timezone: 'Europe/London',
  });
  assert.equal(job.icon, 'sun');
  assert.equal(job.schedule, 'every 15m');
  assert.deepEqual(job.options.enabled_toolsets, []);
  assert.equal(job.options.failure_deliver, 'slack');
  assert.deepEqual(job.options.context_from, ['in']);
  assert.equal(job.options.timezone, 'Europe/London');
  assert.notEqual(
    core.automationJobKey({ ...job, gatewayId: 'a' }),
    core.automationJobKey({ ...job, gatewayId: 'b' }),
  );
});

test('zone preview follows the chosen clock across DST, not the workstation', () => {
  assert.deepEqual(
    core
      .previewCronTimes('0 8 * * *', Date.parse('2026-03-07T14:00:00Z'), 'America/New_York', 2)
      .map((n) => new Date(n).toISOString()),
    ['2026-03-08T12:00:00.000Z', '2026-03-09T12:00:00.000Z'],
  );
  assert.deepEqual(core.previewCronTimes('2027-01-01T08:00', 0, 'Asia/Shanghai'), [
    Date.parse('2027-01-01T00:00Z'),
  ]);
  assert.deepEqual(core.previewCronTimes('bad', 0, 'invalid'), []);
});
test('official catalog exposes typed plugin fields', () => {
  const [item] = core.normalizeGatewayBlueprints([
    {
      key: 'demo:a',
      plugin: 'demo',
      source: 'plugin',
      fields: [
        { type: 'enum', name: 'day', options: ['a', 'b'] },
        { type: 'deliver', name: 'deliver' },
        { type: 'time', name: 'time', options: [] },
        { type: 'text', name: 'target', options: [] },
      ],
    },
  ]);
  assert.equal(item.nativeKey, 'demo:a');
  assert.equal(item.slots[0].type, 'select');
  assert.equal(item.slots[0].required, true);
  assert.equal(item.slots[2].type, 'time');
  assert.equal(item.slots[3].type, 'text');
});

test('explicit false and zero survive schedule normalization', () => {
  const { options } = core.normalizeCronJobRow({ id: 'x', catch_up: false, wrap_response: false, grace_minutes: 0 });
  assert.equal(options.catch_up, false);
  assert.equal(options.wrap_response, false);
  assert.equal(options.grace_minutes, 0);
});

test('previews respect explicit offsets and discard expired or invalid calendar slots', () => {
  const from = Date.parse('2031-01-01T00:00:00Z');
  assert.deepEqual(core.previewCronTimes('2031-01-01T03:00:00+02:00', from, 'UTC'), [from + 3600000]);
  assert.deepEqual(core.previewCronTimes('2031-01-01T00:00:00Z', from), []);
  assert.deepEqual(core.previewCronTimes('every 5m', from, 'Asia/Tokyo', 1), [from + 300000]);
  assert.deepEqual(core.previewCronTimes('2031-13-35T99:00', from, 'UTC'), []);
  assert.deepEqual(core.previewCronTimes('0 5 * * *', from, 'Unknown/Zone'), []);
});
