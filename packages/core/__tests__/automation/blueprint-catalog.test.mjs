import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILTIN_BLUEPRINTS,
  buildBlueprintSlashCommand,
  createInitialSlotValues,
  filterBlueprints,
  mergeBlueprintCatalog,
  normalizeGatewayBlueprints,
  renderBlueprintPrompt,
  validateBlueprintSlots,
  validateCronSchedule,
} from '../../dist/index.js';

test('BUILTIN_BLUEPRINTS all have valid default schedules and unique slugs', () => {
  const slugs = new Set();
  for (const bp of BUILTIN_BLUEPRINTS) {
    assert.ok(bp.slug);
    assert.equal(slugs.has(bp.slug), false, `duplicate slug ${bp.slug}`);
    slugs.add(bp.slug);
    assert.equal(validateCronSchedule(bp.defaultSchedule).valid, true, `invalid schedule on ${bp.slug}`);
    assert.equal(bp.origin, 'builtin');
    assert.ok(bp.titleKey?.startsWith('automation.bp.'), `${bp.slug} titleKey`);
    assert.ok(bp.descriptionKey?.startsWith('automation.bp.'), `${bp.slug} descriptionKey`);
    assert.ok(bp.promptTemplateKey?.startsWith('automation.bp.'), `${bp.slug} promptTemplateKey`);
    assert.ok(['origin', 'local'].includes(bp.defaultDeliver), `${bp.slug} defaultDeliver`);
    assert.equal(typeof bp.defaultContinuity, 'boolean', `${bp.slug} defaultContinuity`);
    assert.ok(Array.isArray(bp.tags) && bp.tags.length >= 2, `${bp.slug} tags`);
    assert.ok(Array.isArray(bp.slots) && bp.slots.length >= 2, `${bp.slug} slots`);
    for (const slot of bp.slots) {
      assert.ok(slot.key && slot.labelKey?.startsWith('automation.bp.'), `${bp.slug}:${slot.key}`);
      if (slot.type === 'select') {
        assert.ok(Array.isArray(slot.options) && slot.options.length >= 2, `${bp.slug}:${slot.key} options`);
        for (const opt of slot.options) {
          assert.ok(opt.value && (opt.labelKey?.startsWith('automation.bp.') || typeof opt.label === 'string'));
        }
      } else {
        assert.ok(['text', 'textarea', 'number', 'time'].includes(slot.type));
      }
    }
  }
  assert.deepEqual(
    BUILTIN_BLUEPRINTS.map((b) => [b.slug, b.category, b.defaultContinuity]),
    [
      ['morning-brief', 'briefing', false],
      ['pr-triage', 'engineering', false],
      ['nightly-audit', 'engineering', false],
      ['weekly-digest', 'briefing', true],
      ['dep-watch', 'monitoring', false],
      ['web-monitor', 'monitoring', true],
      ['memory-distill', 'knowledge', true],
      ['custom-routine', 'custom', false],
    ],
  );
  assert.deepEqual(BUILTIN_BLUEPRINTS[0].tags, ['daily', 'digest']);
  assert.equal(BUILTIN_BLUEPRINTS[0].slots[0].required, true);
  assert.equal(BUILTIN_BLUEPRINTS[0].slots[0].defaultValue, 'GitHub, Calendar, Priority Alerts');
  assert.deepEqual(
    BUILTIN_BLUEPRINTS[0].slots[1].options?.map((o) => o.value),
    ['concise', 'detailed', 'executive'],
  );
  assert.equal(BUILTIN_BLUEPRINTS[1].slots[0].required, true);
  assert.equal(BUILTIN_BLUEPRINTS[2].slots[0].required, true);
  assert.equal(BUILTIN_BLUEPRINTS[2].slots[1].defaultValue, 'npm test');
  assert.equal(BUILTIN_BLUEPRINTS[3].slots[0].required, true);
  assert.equal(BUILTIN_BLUEPRINTS[3].defaultSchedule, '0 17 * * 5');
  assert.equal(BUILTIN_BLUEPRINTS[4].slots[0].defaultValue, 'npm');
  assert.equal(BUILTIN_BLUEPRINTS[5].slots[1].required, true);
  assert.equal(BUILTIN_BLUEPRINTS[5].defaultSchedule, '0 * * * *');
  assert.equal(BUILTIN_BLUEPRINTS[6].slots[0].defaultValue, '7');
  assert.equal(BUILTIN_BLUEPRINTS[7].slots[0].required, true);
});

test('normalizeGatewayBlueprints & mergeBlueprintCatalog override builtins by slug and keep origin truthful', () => {
  const gwItems = normalizeGatewayBlueprints({
    blueprints: [
      {
        slug: 'morning-brief',
        title: 'Gateway Morning Brief',
        description: 'Synced from gateway',
        category: 'briefing',
        default_schedule: '30 7 * * 1-5',
        prompt_template: 'Run brief for {{focus}}',
        slots: [
          { key: 'focus', type: 'text', required: true, default: 'Inbox' },
          { key: 'mode', choices: ['fast', 'deep'], default: 'fast' },
        ],
        tags: ['gateway'],
      },
      {
        name: 'custom-gateway-flow',
        display_name: 'Display Custom',
        summary: 'Short summary',
        category: 'alert',
        deliver: 'local',
        continuity: true,
        schedule: '0 * * * *',
        prompt: 'Watch {{service}}',
        slots: [
          null,
          'not-object',
          { id: 'slot_only_id' },
          { key: '   ' },
          { key: 'window', type: 'multiline', default: 7, placeholder: 'desc', description: 'detail' },
          { key: 'pick', type: 'choice', options: ['a', { id: 'b', label: 'B' }, { value: 'c' }, {}] },
          { key: 'n', type: 'integer' },
          { key: 'tm', type: 'time' },
          { key: 'empty_opts', options: [{}] },
        ],
      },
      null,
      { slug: 'MORNING-BRIEF', title: 'Duplicate ignored' },
      { title: 'No slug ignored' },
    ],
  });

  assert.equal(gwItems.length, 2);
  assert.equal(gwItems[0].origin, 'gateway');
  assert.equal(gwItems[0].slots[1].type, 'select');
  assert.equal(gwItems[0].slots[1].options?.length, 2);
  assert.equal(gwItems[1].slug, 'custom-gateway-flow');
  assert.equal(gwItems[1].category, 'monitoring');
  assert.equal(gwItems[1].defaultDeliver, 'local');
  assert.equal(gwItems[1].defaultContinuity, true);

  assert.equal(normalizeGatewayBlueprints({ items: [{ slug: 'i1', category: 'dev' }, { slug: 'i2', category: 'learning' }, { slug: 'i3', category: 'digest' }, { slug: 'i4', category: 'unknown' }] }).length, 4);
  assert.equal(normalizeGatewayBlueprints({ catalog: [{ id: 'c1', category: 'ci' }] }).length, 1);
  assert.deepEqual(normalizeGatewayBlueprints([{ slug: 'a' }, { slug: 'a' }]).map((x) => x.slug), ['a']);
  assert.deepEqual(normalizeGatewayBlueprints({}), []);

  const merged = mergeBlueprintCatalog(
    [...gwItems, { ...gwItems[0], title: 'Dup ignored' }, { ...gwItems[0], slug: 'MORNING-BRIEF' }],
    [...BUILTIN_BLUEPRINTS, { ...BUILTIN_BLUEPRINTS[0], titleKey: 'dup' }],
  );
  assert.equal(merged.length, 9);
  const overridden = merged.find((b) => b.slug === 'morning-brief');
  assert.equal(overridden?.origin, 'gateway');
  assert.equal(overridden?.title, 'Gateway Morning Brief');
  assert.equal(merged.find((b) => b.slug === 'pr-triage')?.origin, 'builtin');
  assert.equal(normalizeGatewayBlueprints(null).length, 0);
  assert.equal(normalizeGatewayBlueprints('bad').length, 0);
  assert.deepEqual(gwItems[1].slots.map((s) => [s.key, s.type, s.required, s.defaultValue, s.label, s.placeholder, s.description]), [
    ['slot_only_id', 'text', false, undefined, 'slot_only_id', undefined, undefined],
    ['window', 'textarea', false, '7', 'window', 'desc', 'detail'],
    ['pick', 'select', false, undefined, 'pick', undefined, undefined],
    ['n', 'number', false, undefined, 'n', undefined, undefined],
    ['tm', 'time', false, undefined, 'tm', undefined, undefined],
    ['empty_opts', 'text', false, undefined, 'empty_opts', undefined, undefined],
  ]);
  assert.deepEqual(gwItems[1].slots[2].options, [
    { value: 'a', label: 'a' },
    { value: 'b', label: 'B' },
    { value: 'c', label: 'c' },
  ]);
});

test('slot initialization, validation, prompt rendering, slash command building, and filtering work consistently', () => {
  const webMonitor = BUILTIN_BLUEPRINTS.find((b) => b.slug === 'web-monitor');
  assert.ok(webMonitor);

  const initial = createInitialSlotValues(webMonitor.slots);
  assert.equal(initial.target, '');
  assert.ok(initial.condition);

  const missingCheck = validateBlueprintSlots(webMonitor.slots, initial);
  assert.equal(missingCheck.valid, false);
  assert.deepEqual(missingCheck.missingKeys, ['target']);

  const filled = { ...initial, target: 'https://status.example.com' };
  assert.equal(validateBlueprintSlots(webMonitor.slots, filled).valid, true);

  const prompt = renderBlueprintPrompt(
    'Monitor {{target}} when {{ condition }} extra={{extra}}',
    [{ key: 'target', type: 'text' }, { key: 'condition', type: 'text', defaultValue: 'down' }],
    { target: 'https://status.example.com', extra: 'yes' },
  );
  assert.equal(prompt, 'Monitor https://status.example.com when down extra=yes');

  const slashCmd = buildBlueprintSlashCommand(
    ' web-monitor ',
    [{ key: 'a', type: 'text', defaultValue: 'def' }, { key: 'b', type: 'text' }, { key: 'empty', type: 'text' }, { key: 'eq', type: 'text' }],
    { b: 'a"b\\c', empty: '  ', eq: 'k=1' },
    '0 9 * * *',
  );
  assert.equal(
    slashCmd,
    '/blueprint web-monitor a=def b="a\\"b\\\\c" eq="k=1" schedule="0 9 * * *"',
  );

  const slashDefault = buildBlueprintSlashCommand('web-monitor', [{ key: 'x', type: 'text' }], {});
  assert.equal(slashDefault, '/blueprint web-monitor');
  assert.equal(buildBlueprintSlashCommand('web-monitor', [{ key: 'x', type: 'text' }], { x: "q's" }, '   '), `/blueprint web-monitor x="q's"`);

  assert.deepEqual(createInitialSlotValues([{ key: 'no_def', type: 'text' }]), { no_def: '' });
  assert.deepEqual(validateBlueprintSlots([{ key: 'req_missing', type: 'text', required: true }, { key: 'ok', type: 'text', required: true }], { ok: ' yes ', req_missing: '   ' }), { valid: false, missingKeys: ['req_missing'] });
  assert.equal(renderBlueprintPrompt('  Hi {{ a[0] }} {{a.b}}  ', [{ key: 'a[0]', type: 'text', defaultValue: 'X' }], { 'a.b': ' Y ' }), 'Hi X Y');

  const engineeringOnly = filterBlueprints(BUILTIN_BLUEPRINTS, { category: 'engineering' });
  assert.deepEqual(
    engineeringOnly.map((b) => b.slug),
    ['pr-triage', 'nightly-audit'],
  );

  assert.equal(filterBlueprints(BUILTIN_BLUEPRINTS, { category: 'all' }).length, 8);
  assert.equal(filterBlueprints(BUILTIN_BLUEPRINTS, { category: 'custom' }).length, 1);
  assert.equal(filterBlueprints(BUILTIN_BLUEPRINTS, { query: 'brief' }).length, 1);
  assert.equal(filterBlueprints(BUILTIN_BLUEPRINTS, { query: 'cve' }).length, 1);
  assert.equal(
    filterBlueprints([{ slug: 's', category: 'custom', origin: 'gateway', defaultSchedule: '0 * * * *', slots: [] }], { query: 'missing' }).length,
    0,
  );
  assert.equal(
    filterBlueprints(
      [{ slug: 's1', title: 'Custom Title', description: 'FindMeDesc', category: 'custom', origin: 'gateway', defaultSchedule: '0 * * * *', slots: [] }],
      { query: 'findmedesc' },
    ).length,
    1,
  );
  assert.equal(
    filterBlueprints(
      [{ slug: 's2', category: 'custom', origin: 'gateway', defaultSchedule: '0 * * * *', slots: [] }],
      { query: 'resolved-hit' },
      () => ({ title: 'Resolved-Hit', description: '' }),
    ).length,
    1,
  );
  assert.equal(
    filterBlueprints(
      [{ slug: 's3', category: 'custom', origin: 'gateway', defaultSchedule: '0 * * * *', slots: [] }],
      { query: 'desc-hit' },
      () => ({ title: 'X', description: 'Desc-Hit' }),
    ).length,
    1,
  );
});
