/**
 * Subtask 1B Round 5 regression tests (UI) —
 * R4-P1-4 (ProjectDirectoryPicker create/rename retains onSelectPath / onPathRenamed across intervening render during held parent refresh),
 * R4-P1-5 (SkillInstallDialog & MobileBotSubpagePanel isolate Gateway A late search/rejection from Gateway B, preserve query, reload for B before enabling Install),
 * R4-P2-2 (CapabilityNotice strips dotted Windows paths & Unicode POSIX paths in zh-CN & en-US while keeping 1.1.2).
 * (packages/ui/__tests__/compat-1b-round5-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  classifySkillsRpcError,
  createGatewayCapabilityStore,
  resolveCapabilityFeedback,
} from '@hermes-flux/core';
import {
  CapabilityNotice,
  ProjectDirectoryPicker,
  setLocale,
} from '../dist/index.js';
import {
  SkillInstallDialog,
  buildSkillsCapabilityNotice,
} from '../dist/components-react/settings/SkillInstallDialog.js';
import { MobileBotSubpagePanel } from '../dist/components-react/mobile/MobileBotSubpage.js';
import { createHookDriver } from './helpers/hookDriver.mjs';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

test('R4-P1-4: ProjectDirectoryPicker fires onSelectPath and onPathRenamed when parent refresh is held across an intervening render', async () => {
  setLocale('en-US');

  // 1. Create folder with held parent refresh + intervening render
  {
    const driver = createHookDriver();
    const selected = [];
    let browseCount = 0;
    const heldRefresh = createDeferred();

    const makeProps = () => ({
      value: '/srv',
      isConnected: true,
      variant: 'desktop',
      gatewayId: 'gw-create',
      profileName: 'work',
      onSelectPath: (p, name) => selected.push([p, name]),
      onBrowse: async () => {
        browseCount += 1;
        if (browseCount === 1) {
          return {
            ok: true,
            currentPath: '/srv',
            rootPath: '/srv',
            source: 'gateway_api',
            canCreate: true,
            canRename: true,
            entries: [{ name: 'alpha', path: '/srv/alpha' }],
          };
        }
        return await heldRefresh.promise;
      },
      onCreateDirectory: async (parent, name) => ({ ok: true, path: `${parent}/${name}` }),
    });

    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    await flushMicrotasks();
    let tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    // Start create under root
    driver.findByTestId(tree, 'dir-picker-new-root-folder').props.onClick();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    driver.findByTestId(tree, 'dir-picker-create-input').props.onChange({
      currentTarget: { value: 'fresh-dir' },
    });
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    const commitPromise = driver.findByTestId(tree, 'dir-picker-create-confirm').props.onClick();
    await flushMicrotasks();
    // Intervening render while parent refresh is still pending and inlineMode has been set to null!
    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    heldRefresh.resolve({
      ok: true,
      currentPath: '/srv',
      rootPath: '/srv',
      source: 'gateway_api',
      canCreate: true,
      canRename: true,
      entries: [
        { name: 'alpha', path: '/srv/alpha' },
        { name: 'fresh-dir', path: '/srv/fresh-dir' },
      ],
    });
    await commitPromise;
    await flushMicrotasks();
    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    assert.deepEqual(
      selected,
      [['/srv/fresh-dir', 'fresh-dir']],
      'create MUST fire onSelectPath even when an intervening render occurs during held parent refresh',
    );
  }

  // 2. Rename folder with held parent refresh + intervening render
  {
    const driver = createHookDriver();
    const renamed = [];
    let browseCount = 0;
    const heldRefresh = createDeferred();

    const makeProps = () => ({
      value: '/srv/alpha',
      isConnected: true,
      variant: 'desktop',
      gatewayId: 'gw-rename',
      profileName: 'work',
      onSelectPath: () => {},
      onPathRenamed: (oldPath, newPath) => renamed.push([oldPath, newPath]),
      onBrowse: async () => {
        browseCount += 1;
        if (browseCount === 1) {
          return {
            ok: true,
            currentPath: '/srv',
            rootPath: '/srv',
            source: 'gateway_api',
            canCreate: true,
            canRename: true,
            entries: [{ name: 'alpha', path: '/srv/alpha' }],
          };
        }
        return await heldRefresh.promise;
      },
      onRenameDirectory: async () => ({ ok: true, path: '/srv/renamed-alpha' }),
    });

    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    await flushMicrotasks();
    let tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    driver.findByProp(tree, 'data-dir-rename', '/srv/alpha').props.onClick();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    driver.findByTestId(tree, 'dir-picker-rename-input').props.onChange({
      currentTarget: { value: 'renamed-alpha' },
    });
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    const commitPromise = driver.findByTestId(tree, 'dir-picker-rename-confirm').props.onClick();
    await flushMicrotasks();
    // Intervening render while parent refresh is held
    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    heldRefresh.resolve({
      ok: true,
      currentPath: '/srv',
      rootPath: '/srv',
      source: 'gateway_api',
      canCreate: true,
      canRename: true,
      entries: [{ name: 'renamed-alpha', path: '/srv/renamed-alpha' }],
    });
    await commitPromise;
    await flushMicrotasks();
    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    assert.deepEqual(
      renamed,
      [['/srv/alpha', '/srv/renamed-alpha']],
      'rename MUST fire onPathRenamed even when an intervening render occurs during held parent refresh',
    );
  }
});

test('R4-P1-5: SkillInstallDialog (dialog & page) and MobileBotSubpagePanel isolate Gateway A late search/rejection from Gateway B, preserve query, and reload B before enabling Install', async () => {
  setLocale('en-US');

  for (const presentation of ['dialog', 'page']) {
    const driver = createHookDriver();
    const searchGateA = createDeferred();
    const searchGateB = createDeferred();
    const calls = [];
    let currentGw = 'A';

    const makeProps = (gwId) => ({
      open: true,
      presentation,
      gatewayId: gwId,
      gatewayVersion: '1.1.2',
      targetProfile: 'default',
      installedNames: new Set(),
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: async (_profile, query) => {
        const snapGw = currentGw;
        calls.push([snapGw, 'search', query]);
        if (snapGw === 'A') return await searchGateA.promise;
        return await searchGateB.promise;
      },
      onInstallSkill: async (_profile, ref) => {
        calls.push([currentGw, 'install', ref]);
        return { ok: true };
      },
    });

    // Open on Gateway A (A's search is held)
    driver.render(React.createElement(SkillInstallDialog, makeProps('A')));
    await flushMicrotasks();
    let tree = driver.render(React.createElement(SkillInstallDialog, makeProps('A')));

    // User types query draft while on A
    driver.findByType(tree, 'input').props.onChange({
      target: { value: 'keep-query' },
      currentTarget: { value: 'keep-query' },
    });
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('A')));

    // Switch to Gateway B while A's search is still pending
    currentGw = 'B';
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    await flushMicrotasks();
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));

    // Query draft must be preserved across gateway switch
    assert.equal(
      driver.findByType(tree, 'input')?.props?.value,
      'keep-query',
      `${presentation}: query draft must be preserved when switching A -> B`,
    );
    // Fresh search for B must have been triggered
    assert.ok(
      calls.some(([gw, op]) => gw === 'B' && op === 'search'),
      `${presentation}: switching A -> B while open must trigger a fresh search for B`,
    );

    // Now Gateway A's late search resolves with gw-a/only-a!
    searchGateA.resolve({
      ok: true,
      data: {
        rows: [{ name: 'only-a', identifier: 'gw-a/only-a', installed: false }],
        page: 1,
        totalPages: 1,
        total: 1,
      },
    });
    await flushMicrotasks();
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));

    // gw-a/only-a MUST NOT render on Gateway B!
    const allTextsBeforeB = driver.collectText(tree);
    assert.ok(
      !allTextsBeforeB.includes('only-a'),
      `${presentation}: Gateway A late search row MUST NOT render on Gateway B`,
    );
    assert.equal(
      calls.filter(([, op]) => op === 'install').length,
      0,
      `${presentation}: Gateway A skill must never be installable on B`,
    );

    // Resolve Gateway B's search -> only-b renders cleanly
    searchGateB.resolve({
      ok: true,
      data: {
        rows: [{ name: 'only-b', identifier: 'gw-b/only-b', installed: false }],
        page: 1,
        totalPages: 1,
        total: 1,
      },
    });
    await flushMicrotasks();
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    assert.ok(driver.collectText(tree).includes('only-b'), `${presentation}: Gateway B row must render`);
  }

  // Late rejection from Gateway A must NOT show A's capability notice on Gateway B
  {
    const driver = createHookDriver();
    const rejectGateA = createDeferred();
    const resolveGateB = createDeferred();
    let currentGw = 'A';

    const makeProps = (gwId) => ({
      open: true,
      presentation: 'dialog',
      gatewayId: gwId,
      gatewayVersion: '1.1.2',
      targetProfile: 'default',
      installedNames: new Set(),
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: async () => {
        if (currentGw === 'A') return await rejectGateA.promise;
        return await resolveGateB.promise;
      },
      onInstallSkill: async () => ({ ok: true }),
    });

    driver.render(React.createElement(SkillInstallDialog, makeProps('A')));
    await flushMicrotasks();
    currentGw = 'B';
    driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    await flushMicrotasks();

    // A rejects late with deprecated hub error
    rejectGateA.resolve({
      ok: false,
      skillsError: classifySkillsRpcError({ code: 4000, message: 'skills.sh deprecated' }, 'en'),
    });
    await flushMicrotasks();
    let tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    assert.equal(
      driver.findByTestId(tree, 'skill-hub-capability-notice'),
      null,
      'Gateway A late rejection MUST NOT show notice on Gateway B',
    );

    resolveGateB.resolve({
      ok: true,
      data: { rows: [], page: 1, totalPages: 1, total: 0 },
    });
    await flushMicrotasks();
  }

  // MobileBotSubpagePanel: hold A search, switch to B, resolve A -> A's skill must NOT render on B
  {
    const driver = createHookDriver();
    const gateA = createDeferred();
    const gateB = createDeferred();
    let activeGw = 'gw-mob-a';

    const buildMobProps = (gwId) => {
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
            activeBotId: 'work',
            roster: [{ name: 'work', displayName: 'Work' }],
            availableModels: [],
            activeDetail: {
              name: 'work',
              displayName: 'Work',
              description: '',
              model: '',
              soul: '',
              toolsets: { authoritative: true, rows: [] },
              skills: { authoritative: true, rows: [] },
              mcpServers: { authoritative: true, rows: [] },
            },
            activeDraft: {
              displayName: 'Work',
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
          onSearchSkillsHub: async () => (activeGw === 'gw-mob-a' ? await gateA.promise : await gateB.promise),
          onInstallSkill: async () => ({ ok: true }),
        },
        onBack: () => {},
        onOpenBotChat: () => {},
        onOpenProviders: () => {},
      };
    };

    let tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('gw-mob-a')));
    driver.findByTestId(tree, 'bot-skill-install-btn').props.onClick();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('gw-mob-a')));
    await flushMicrotasks();

    // Switch MobileBotSubpagePanel to gw-mob-b while gw-mob-a's search is held
    activeGw = 'gw-mob-b';
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('gw-mob-b')));
    await flushMicrotasks();

    gateA.resolve({
      ok: true,
      data: {
        rows: [{ name: 'mob-only-a', identifier: 'gw-a/mob-only-a', installed: false }],
        page: 1,
        totalPages: 1,
        total: 1,
      },
    });
    await flushMicrotasks();
    tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('gw-mob-b')));
    assert.ok(
      !driver.collectText(tree).includes('mob-only-a'),
      'MobileBotSubpagePanel must NOT leak Gateway A search results onto Gateway B',
    );
    gateB.resolve({ ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } });
    await flushMicrotasks();
  }
});

test('R4-P2-2 (Rendered UI): CapabilityNotice strips dotted Windows account paths and Unicode POSIX paths in zh-CN & en-US while keeping 1.1.2', () => {
  const payload =
    'Revoked from C:\\Users\\alice.smith\\skills\\alpha and /home/用户名/skills via wss://private.example/ws';

  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    const rpcErr = classifySkillsRpcError({ code: -32000, message: payload }, lang);
    const notice = buildSkillsCapabilityNotice(rpcErr, { gatewayId: 'gw-san', currentVersion: '1.1.2' });
    const html = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: notice }));
    for (const forbidden of ['alice.smith', '\\skills\\alpha', '用户名', '用户名/skills', 'wss://', 'private.example']) {
      assert.ok(!html.includes(forbidden), `${locale} CapabilityNotice leaked "${forbidden}" in: ${html}`);
    }

    // SemVer 1.1.2 preserved in low-version notice
    const store = createGatewayCapabilityStore();
    store.applyStatusSnapshot('gw-old', { verified: true, rawVersion: '0.22.5' });
    const lowFb = resolveCapabilityFeedback(store.getProfile('gw-old'), 'fileVersionRollback', { lang });
    const lowHtml = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: lowFb }));
    assert.ok(lowHtml.includes('1.1.2'), `${locale} low-version notice must preserve 1.1.2`);
  }
});
