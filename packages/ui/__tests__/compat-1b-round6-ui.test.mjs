/**
 * Subtask 1B Round 6 regression tests (UI) —
 * R5-P1-2 (SkillInstallDialog render-time scope binding: zero transient A row/button on very first B render across dialog, page, and mobile),
 * R5-P1-3 (late A install rejection must NOT unlock pending B install or allow duplicate B install in dialog & page),
 * R5-P2-1 (MobileBotSubpage preserves skill installer subview & query draft across gateway-only switch on same bot),
 * R5-P2-2 (ProjectDirectoryPicker maps failed recovery errors to localized safe copy without exposing raw URLs/paths),
 * R5-P2-3 (rendered CapabilityNotice redacts space-containing Windows & POSIX paths in zh-CN & en-US while keeping 1.1.2).
 * (packages/ui/__tests__/compat-1b-round6-ui.test.mjs)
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

function findAllByType(tree, typeName, acc = []) {
  if (!tree || typeof tree !== 'object') return acc;
  if (Array.isArray(tree)) {
    for (const item of tree) findAllByType(item, typeName, acc);
    return acc;
  }
  if (tree.type === typeName) acc.push(tree);
  findAllByType(tree.props?.children, typeName, acc);
  return acc;
}

function findInstallButton(driver, tree) {
  const buttons = findAllByType(tree, 'button');
  return (
    buttons.find((b) => {
      const txt = driver.collectText(b);
      return txt.includes('Install') || txt.includes('Installing');
    }) ?? null
  );
}

test('R5-P1-2: SkillInstallDialog hides Gateway A rows/buttons on the very first Gateway B render (zero transient window) and rejects stale A install clicks', async () => {
  setLocale('en-US');

  for (const presentation of ['dialog', 'page']) {
    const driver = createHookDriver();
    const searchGateB = createDeferred();
    const installCalls = [];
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
      onSearchSkills: async () => {
        if (currentGw === 'A') {
          return {
            ok: true,
            data: {
              rows: [{ name: 'only-A', identifier: 'gw-A/only-A', installed: false }],
              page: 1,
              totalPages: 1,
              total: 1,
            },
          };
        }
        return await searchGateB.promise;
      },
      onInstallSkill: async (_profile, ref) => {
        installCalls.push([currentGw, 'install', ref]);
        return { ok: true };
      },
    });

    // Mount and fully load Gateway A's skill row
    driver.render(React.createElement(SkillInstallDialog, makeProps('A')));
    await flushMicrotasks();
    const treeA = driver.render(React.createElement(SkillInstallDialog, makeProps('A')));
    assert.ok(driver.collectText(treeA).includes('only-A'), `${presentation}: Gateway A row should load first`);
    const staleInstallBtnA = findInstallButton(driver, treeA);
    assert.ok(staleInstallBtnA, `${presentation}: Gateway A install button should exist`);

    // Switch to Gateway B and inspect the VERY FIRST B render tree (returned before effect re-render!)
    currentGw = 'B';
    const firstTreeB = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    assert.ok(
      !driver.collectText(firstTreeB).includes('only-A'),
      `${presentation}: VERY FIRST Gateway B render MUST NOT display Gateway A loaded row`,
    );
    assert.equal(
      findInstallButton(driver, firstTreeB),
      null,
      `${presentation}: VERY FIRST Gateway B render MUST NOT render an Install button for Gateway A`,
    );

    // Even invoking a stale onClick reference captured from A's render after switching to B must be rejected
    await staleInstallBtnA.props.onClick?.();
    await flushMicrotasks();
    assert.deepEqual(
      installCalls,
      [],
      `${presentation}: stale Gateway A install click MUST NOT invoke onInstallSkill on Gateway B`,
    );

    searchGateB.resolve({ ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } });
    await flushMicrotasks();
  }
});

test('R5-P1-3: late Gateway A install rejection MUST NOT unlock a pending Gateway B install or allow duplicate B install clicks', async () => {
  setLocale('en-US');

  for (const presentation of ['dialog', 'page']) {
    const driver = createHookDriver();
    const installGateA = createDeferred();
    const installGateB = createDeferred();
    const installCalls = [];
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
      onSearchSkills: async () => {
        if (currentGw === 'A') {
          return {
            ok: true,
            data: {
              rows: [{ name: 'only-A', identifier: 'gw-A/only-A', installed: false }],
              page: 1,
              totalPages: 1,
              total: 1,
            },
          };
        }
        return {
          ok: true,
          data: {
            rows: [{ name: 'only-B', identifier: 'gw-B/only-B', installed: false }],
            page: 1,
            totalPages: 1,
            total: 1,
          },
        };
      },
      onInstallSkill: async (_profile, ref) => {
        const snapGw = currentGw;
        installCalls.push([snapGw, 'install', ref]);
        if (snapGw === 'A') return await installGateA.promise;
        return await installGateB.promise;
      },
    });

    // 1. Load A and start installing gw-A/only-A (held)
    driver.render(React.createElement(SkillInstallDialog, makeProps('A')));
    await flushMicrotasks();
    let tree = driver.render(React.createElement(SkillInstallDialog, makeProps('A')));
    const btnA = findInstallButton(driver, tree);
    assert.ok(btnA);
    btnA.props.onClick();
    await flushMicrotasks();

    // 2. Switch to B, load B's results, and start installing gw-B/only-B (held)
    currentGw = 'B';
    driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    await flushMicrotasks();
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    assert.ok(driver.collectText(tree).includes('only-B'));
    const btnB1 = findInstallButton(driver, tree);
    assert.ok(btnB1);
    btnB1.props.onClick();
    await flushMicrotasks();
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    assert.equal(findInstallButton(driver, tree)?.props?.disabled, true, `${presentation}: B install button should be locked while pending`);

    // 3. Reject Gateway A's late held install while B's install is STILL pending!
    installGateA.reject(new Error('Gateway A timed out'));
    await flushMicrotasks();
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));

    const btnBAfterLateA = findInstallButton(driver, tree);
    assert.equal(
      btnBAfterLateA?.props?.disabled,
      true,
      `${presentation}: late Gateway A install rejection MUST NOT unlock Gateway B pending install button`,
    );
    // Attempting a second click while B is pending must NOT issue a duplicate B install
    btnBAfterLateA?.props?.onClick?.();
    await flushMicrotasks();
    assert.deepEqual(
      installCalls.filter(([gw]) => gw === 'B'),
      [['B', 'install', 'gw-B/only-B']],
      `${presentation}: duplicate Gateway B install must be blocked while first B install is pending`,
    );

    // 4. Rejecting B's own install unlocks B cleanly
    installGateB.reject(new Error('B failed'));
    await flushMicrotasks();
    tree = driver.render(React.createElement(SkillInstallDialog, makeProps('B')));
    assert.equal(
      findInstallButton(driver, tree)?.props?.disabled,
      false,
      `${presentation}: B's own rejection must unlock B's install button`,
    );
  }
});

test('R5-P2-1 & R5-P1-2 (Mobile): MobileBotSubpagePanel preserves skill installer subview and query across gateway-only switch, hides A rows on first B render, and loads B results', async () => {
  setLocale('en-US');
  const driver = createHookDriver();
  const searchCalls = [];
  const searchGateB = createDeferred();
  let activeGw = 'A';

  const buildMobProps = (gwId, botId = 'work') => {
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
            { name: 'ops', displayName: 'Ops' },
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
        onSearchSkillsHub: async (_profile, query) => {
          const snapGw = activeGw;
          searchCalls.push([snapGw, query]);
          if (snapGw === 'A') {
            return {
              ok: true,
              data: {
                rows: [{ name: 'only-A', identifier: 'gw-A/only-A', installed: false }],
                page: 1,
                totalPages: 1,
                total: 1,
              },
            };
          }
          return await searchGateB.promise;
        },
        onInstallSkill: async () => ({ ok: true }),
      },
      onBack: () => {},
      onOpenBotChat: () => {},
      onOpenProviders: () => {},
    };
  };

  // 1. Open skill installer on Mobile for bot 'work', Gateway A
  let tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('A', 'work')));
  driver.findByTestId(tree, 'bot-skill-install-btn').props.onClick();
  tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('A', 'work')));
  await flushMicrotasks();
  tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('A', 'work')));
  assert.ok(driver.collectText(tree).includes('only-A'), 'Mobile installer loads Gateway A skill');

  // 2. Type 'keep' in the search input
  const inputA = driver.findByType(tree, 'input');
  assert.ok(inputA, 'Mobile installer search input must exist');
  inputA.props.onChange({ target: { value: 'keep' }, currentTarget: { value: 'keep' } });
  tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('A', 'work')));

  // 3. Switch ONLY gateway A -> B on the SAME bot 'work'
  activeGw = 'B';
  const firstBTree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('B', 'work')));
  // Very first B render must NOT display Gateway A's row
  assert.ok(!driver.collectText(firstBTree).includes('only-A'), 'First mobile B render must hide Gateway A row');
  await flushMicrotasks();
  tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('B', 'work')));

  // Installer subview MUST stay open (not reset back to list!) and preserve query 'keep'
  assert.ok(
    driver.findByProp(tree, 'data-skill-install-dialog', 'true'),
    'MobileBotSubpagePanel MUST keep skill installer subview open across gateway-only switch',
  );
  assert.equal(
    driver.findByType(tree, 'input')?.props?.value,
    'keep',
    'MobileBotSubpagePanel MUST preserve search query draft across gateway-only switch',
  );
  assert.deepEqual(
    searchCalls,
    [
      ['A', ''],
      ['B', 'keep'],
    ],
    'Mobile gateway switch must search B with preserved query "keep"',
  );

  // 4. Resolve B's search -> B's result renders ready to install
  searchGateB.resolve({
    ok: true,
    data: {
      rows: [{ name: 'only-B', identifier: 'gw-B/only-B', installed: false }],
      page: 1,
      totalPages: 1,
      total: 1,
    },
  });
  await flushMicrotasks();
  tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('B', 'work')));
  assert.ok(driver.collectText(tree).includes('only-B'), 'Mobile installer displays Gateway B result');
  assert.ok(findInstallButton(driver, tree), 'Gateway B result is ready to install');

  // 5. Switching the bot itself ('work' -> 'ops') DOES reset subview back to list
  driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('B', 'ops')));
  tree = driver.render(React.createElement(MobileBotSubpagePanel, buildMobProps('B', 'ops')));
  assert.equal(
    driver.findByProp(tree, 'data-skill-install-dialog', 'true'),
    null,
    'Switching to a different bot must still reset subview back to list',
  );
});

test('R5-P2-2 (UI): ProjectDirectoryPicker maps failed recovery diagnostics to localized safe text in zh-CN & en-US while keeping draft and recovery action', async () => {
  const rawLeak = 'HTTP 401 from https://private.example/api/status /data/user/0/skills';

  for (const locale of ['zh-CN', 'en-US']) {
    setLocale(locale);
    const driver = createHookDriver();
    const makeProps = () => ({
      value: '/srv/alpha',
      isConnected: true,
      variant: 'desktop',
      gatewayId: 'gw-rec',
      profileName: 'work',
      onSelectPath: () => {},
      onBrowse: async () => ({
        ok: true,
        currentPath: '/srv',
        rootPath: '/srv',
        source: 'gateway_api',
        canCreate: true,
        canRename: true,
        entries: [{ name: 'alpha', path: '/srv/alpha' }],
      }),
      onRenameDirectory: async () => ({
        ok: false,
        error: 'FS_RENAME_CAPABILITY_UNKNOWN',
        code: 'FS_RENAME_UNKNOWN',
        capabilityReason: 'auth-or-unknown',
      }),
      onReauthenticateGateway: async () => ({
        ok: false,
        message: rawLeak,
      }),
    });

    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    await flushMicrotasks();
    let tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    driver.findByProp(tree, 'data-dir-rename', '/srv/alpha').props.onClick();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    driver.findByTestId(tree, 'dir-picker-rename-input').props.onChange({
      currentTarget: { value: 'keep-draft' },
    });
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    driver.findByTestId(tree, 'dir-picker-rename-confirm').props.onClick();
    await flushMicrotasks();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    const actionBtn = driver.findByTestId(tree, 'dir-picker-capability-notice-action');
    assert.ok(actionBtn, `${locale}: recovery action button must render`);
    actionBtn.props.onClick();
    await flushMicrotasks();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    const visibleText = driver.collectText(tree);
    for (const bad of ['https://', 'private.example', '/api/status', '/data/user/0/skills', 'HTTP 401']) {
      assert.ok(!visibleText.includes(bad), `${locale}: picker leaked "${bad}" in "${visibleText}"`);
    }
    assert.equal(
      driver.findByTestId(tree, 'dir-picker-rename-input')?.props?.value,
      'keep-draft',
      `${locale}: rename draft must be preserved after failed recovery`,
    );
    assert.ok(
      driver.findByTestId(tree, 'dir-picker-capability-notice-action'),
      `${locale}: recovery notice & action must remain visible after failed recovery`,
    );
  }
});

test('R5-P2-3 (Rendered UI): CapabilityNotice redacts space-containing Windows & POSIX paths in zh-CN & en-US while keeping 1.1.2', () => {
  const payload =
    'Revoked at C:\\Users\\Sample User\\private\\skills and /home/Sample User/private/skills';

  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    const rpcErr = classifySkillsRpcError({ code: -32000, message: payload }, lang);
    const notice = buildSkillsCapabilityNotice(rpcErr, { gatewayId: 'gw-space', currentVersion: '1.1.2' });
    const html = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: notice }));
    for (const bad of ['Sample User', 'Sample', 'User\\private\\skills', 'User/private/skills', '\\private\\skills', '/private/skills']) {
      assert.ok(!html.includes(bad), `${locale}: CapabilityNotice leaked "${bad}" in: ${html}`);
    }

    const store = createGatewayCapabilityStore();
    store.applyStatusSnapshot('gw-old', { verified: true, rawVersion: '0.22.5' });
    const lowFb = resolveCapabilityFeedback(store.getProfile('gw-old'), 'fileVersionRollback', { lang });
    const lowHtml = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: lowFb }));
    assert.ok(lowHtml.includes('1.1.2'), `${locale}: low-version notice must keep 1.1.2`);
  }
});
