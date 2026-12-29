/**
 * Subtask 1B Round 7 regression tests (UI) —
 * R6-P2-1 (MobileBotSubpage synchronously binds add subview to opening bot so bot switches render
 *   list immediately with 0 leaked searches for the previous bot's unsubmitted draft, while gateway-only
 *   changes on the same bot preserve installer + query; SkillInstallDialog clears draft on profile change),
 * R6-P2-2 (rendered CapabilityNotice redacts quoted & unquoted paths with spaces in the final component
 *   in zh-CN & en-US while keeping outside 1.1.2 visible).
 * (packages/ui/__tests__/compat-1b-round7-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  classifySkillsRpcError,
  createGatewayCapabilityStore,
} from '@hermes-flux/core';
import {
  CapabilityNotice,
  setLocale,
} from '../dist/index.js';
import {
  SkillInstallDialog,
  buildSkillsCapabilityNotice,
} from '../dist/components-react/settings/SkillInstallDialog.js';
import { MobileBotSubpagePanel } from '../dist/components-react/mobile/MobileBotSubpage.js';
import { createHookDriver } from './helpers/hookDriver.mjs';

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function buildMobileBotProps(gwId, botId, searchCalls) {
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot(gwId, { verified: true, rawVersion: '1.1.2' });
  return {
    subpage: 'skills',
    settingsSnapshot: {
      isOpen: true,
      section: 'bots',
      selectedGatewayId: gwId,
      selectedGatewayCapabilityProfile: store.getProfile(gwId),
      gateways: [
        { id: gwId, name: gwId, url: `https://${gwId}.example`, status: 'connected', version: '1.1.2', enabled: true },
      ],
      botManagement: {
        status: { status: 'ready' },
        isBusy: false,
        activeBotId: botId,
        roster: [
          { name: 'work', displayName: 'Work' },
          { name: 'other', displayName: 'Other' },
        ],
        availableModels: [],
        activeDetail: {
          name: botId,
          displayName: botId,
          description: '',
          model: '',
          soul: '',
          toolsets: { authoritative: true, rows: [] },
          skills: { authoritative: true, rows: [] },
          mcpServers: { authoritative: true, rows: [] },
        },
        activeDraft: {
          displayName: botId,
          description: '',
          model: '',
          soul: '',
          avatar: { kind: 'unchanged' },
          enabledToolsets: [],
          disabledSkills: [],
          enabledMcpServers: [],
        },
      },
    },
    settingsActions: {
      onNotify: () => {},
      onSearchSkillsHub: async (profile, query) => {
        searchCalls.push([gwId, profile, query]);
        return {
          ok: true,
          data: {
            rows: [{ name: `skill-${gwId}-${profile}`, identifier: `${gwId}/${profile}`, installed: false }],
            page: 1,
            totalPages: 1,
            total: 1,
          },
        };
      },
      onInstallSkill: async () => ({ ok: true }),
    },
    onBack: () => {},
    onOpenBotChat: () => {},
    onOpenProviders: () => {},
  };
}

test('R6-P2-1 (Mobile): changing bots (with or without gateway change) renders list immediately with 0 searches for previous unsubmitted draft, while gateway-only change on same bot preserves query', async () => {
  setLocale('en-US');

  // Flow (a): (A, work) -> type "never submitted" -> switch to (B, other)
  {
    const driver = createHookDriver();
    const searchCalls = [];

    let tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));
    driver.findByTestId(tree, 'bot-skill-install-btn').props.onClick();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));
    await flushMicrotasks();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));

    driver.findByType(tree, 'input').props.onChange({
      target: { value: 'never submitted' },
      currentTarget: { value: 'never submitted' },
    });
    driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));

    // Switch BOTH gateway and bot to (B, other)
    const firstOtherTree = driver.render(
      React.createElement(MobileBotSubpagePanel, buildMobileBotProps('B', 'other', searchCalls)),
    );
    await flushMicrotasks();

    assert.equal(
      driver.findByProp(firstOtherTree, 'data-skill-install-dialog', 'true'),
      null,
      'Flow (a): switching (A, work) -> (B, other) must render list immediately without mounting installer',
    );
    assert.deepEqual(
      searchCalls.filter(([, , q]) => q === 'never submitted'),
      [],
      'Flow (a): unsubmitted draft "never submitted" MUST NEVER be searched on (B, other)',
    );
    assert.deepEqual(
      searchCalls,
      [['A', 'work', '']],
      'Flow (a): switching to (B, other) must issue 0 searches for other',
    );
  }

  // Flow (b): (A, work) -> type "never submitted" -> switch bot only to (A, other)
  {
    const driver = createHookDriver();
    const searchCalls = [];

    let tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));
    driver.findByTestId(tree, 'bot-skill-install-btn').props.onClick();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));
    await flushMicrotasks();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));

    driver.findByType(tree, 'input').props.onChange({
      target: { value: 'never submitted' },
      currentTarget: { value: 'never submitted' },
    });
    driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));

    // Switch bot only to (A, other)
    const firstOtherTree = driver.render(
      React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'other', searchCalls)),
    );
    await flushMicrotasks();

    assert.equal(
      driver.findByProp(firstOtherTree, 'data-skill-install-dialog', 'true'),
      null,
      'Flow (b): switching (A, work) -> (A, other) must render list immediately without mounting installer',
    );
    assert.deepEqual(
      searchCalls,
      [['A', 'work', '']],
      'Flow (b): unsubmitted draft "never submitted" MUST NEVER be searched on (A, other)',
    );
  }

  // Flow (c): (A, work) -> type "keep" -> switch gateway only to (B, work) (same bot)
  {
    const driver = createHookDriver();
    const searchCalls = [];

    let tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));
    driver.findByTestId(tree, 'bot-skill-install-btn').props.onClick();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));
    await flushMicrotasks();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));

    driver.findByType(tree, 'input').props.onChange({
      target: { value: 'keep' },
      currentTarget: { value: 'keep' },
    });
    driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('A', 'work', searchCalls)));

    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('B', 'work', searchCalls)));
    await flushMicrotasks();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobileBotProps('B', 'work', searchCalls)));

    assert.ok(
      driver.findByProp(tree, 'data-skill-install-dialog', 'true'),
      'Flow (c): gateway-only switch on same bot must keep installer open',
    );
    assert.equal(
      driver.findByType(tree, 'input')?.props?.value,
      'keep',
      'Flow (c): gateway-only switch on same bot must preserve "keep" draft',
    );
    assert.deepEqual(
      searchCalls,
      [
        ['A', 'work', ''],
        ['B', 'work', 'keep'],
      ],
      'Flow (c): gateway-only switch on same bot must reload B with "keep"',
    );
  }
});

test('R6-P2-1 (SkillInstallDialog defense-in-depth): targetProfile change while open clears unsubmitted draft instead of searching new bot with old draft', async () => {
  setLocale('en-US');
  const driver = createHookDriver();
  const searchCalls = [];

  const makeProps = (gwId, profile) => ({
    open: true,
    presentation: 'dialog',
    gatewayId: gwId,
    gatewayVersion: '1.1.2',
    targetProfile: profile,
    installedNames: new Set(),
    onClose: () => {},
    onNotify: () => {},
    onSearchSkills: async (prof, query) => {
      searchCalls.push([gwId, prof, query]);
      return { ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } };
    },
    onInstallSkill: async () => ({ ok: true }),
  });

  driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));
  await flushMicrotasks();
  let tree = driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));

  driver.findByType(tree, 'input').props.onChange({
    target: { value: 'never submitted' },
    currentTarget: { value: 'never submitted' },
  });
  driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));

  // Switch targetProfile to 'other' while open remains true
  driver.render(React.createElement(SkillInstallDialog, makeProps('B', 'other')));
  await flushMicrotasks();
  tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B', 'other')));

  assert.equal(
    driver.findByType(tree, 'input')?.props?.value,
    '',
    'SkillInstallDialog must clear prior bot unsubmitted draft when targetProfile changes',
  );
  assert.deepEqual(
    searchCalls.filter(([, , q]) => q === 'never submitted'),
    [],
    'SkillInstallDialog MUST NEVER search new targetProfile with old bot unsubmitted draft',
  );
});

test('R6-P2-2 (Rendered UI): CapabilityNotice redacts quoted & unquoted final-segment spaced paths in zh-CN & en-US while keeping outside 1.1.2', () => {
  const payloads = [
    'Revoked at "C:\\Users\\Sample User\\private\\Client Plans" (1.1.2)',
    'Revoked at "/home/Sample User/private/Client Plans" (1.1.2)',
    'Revoked at C:\\Users\\Sample User\\private\\Client Plans (1.1.2)',
    'Revoked at /home/Sample User/private/Client Plans (1.1.2)',
  ];

  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    for (const payload of payloads) {
      const rpcErr = classifySkillsRpcError({ code: -32000, message: payload }, lang);
      const notice = buildSkillsCapabilityNotice(rpcErr, { gatewayId: 'gw-space', currentVersion: '1.1.2' });
      const html = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: notice }));
      for (const bad of ['Sample', 'private', 'Client', 'Plans', 'C:\\', '/home/']) {
        assert.ok(!html.includes(bad), `${locale} leaked "${bad}" for "${payload}" in: ${html}`);
      }
      assert.ok(html.includes('1.1.2'), `${locale} must preserve outside 1.1.2 for "${payload}" in: ${html}`);
    }
  }
});
