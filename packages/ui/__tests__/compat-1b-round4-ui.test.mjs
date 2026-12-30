/**
 * Subtask 1B Round 4 regression tests — Same-scope editPath isolation, sanitized notice copy,
 * mounted SkillInstallDialog + MobileBotSubpagePanel gatewayId/version & closure fix,
 * MobileGatewayListCard WS handshake diagnostics, 4-way ProjectDirectoryPicker draft preservation,
 * recovery click/failure retention, and Owner UX check
 * (Codex R3 P2-1, P2-3 + Test-Case Review P1-GAP-01, P1-GAP-03, P1-GAP-04, P2-04)
 * (packages/ui/__tests__/compat-1b-round4-ui.test.mjs)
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
  GatewaySettingsPanel,
  ProjectDirectoryPicker,
  setLocale,
} from '../dist/index.js';
import {
  SkillInstallDialog,
  buildSkillsCapabilityNotice,
} from '../dist/components-react/settings/SkillInstallDialog.js';
import { MobileGatewayListCard } from '../dist/components-react/settings/GatewayMobileViews.js';
import { MobileBotSubpagePanel } from '../dist/components-react/mobile/MobileBotSubpage.js';
import { createHookDriver } from './helpers/hookDriver.mjs';

test('Codex P2-1: ProjectDirectoryPicker isolates same-scope inline rename edits across paths (alpha late 501 never leaks onto beta)', async () => {
  setLocale('en-US');
  const driver = createHookDriver();
  let resolveAlpha;

  const props = {
    value: '/srv/alpha',
    isConnected: true,
    variant: 'desktop',
    gatewayId: 'gw-work',
    profileName: 'work',
    onSelectPath: () => {},
    onBrowse: async () => ({
      ok: true,
      currentPath: '/srv',
      rootPath: '/srv',
      source: 'remote_gateway',
      canCreate: true,
      canRename: true,
      entries: [
        { name: 'alpha', path: '/srv/alpha' },
        { name: 'beta', path: '/srv/beta' },
      ],
    }),
    onRenameDirectory: async (targetPath) => {
      if (targetPath === '/srv/alpha') {
        return await new Promise((resolve) => {
          resolveAlpha = () =>
            resolve({
              ok: false,
              error: 'FS_RENAME_UNSUPPORTED_BACKEND',
              code: 'FS_RENAME_DENIED',
              capabilityReason: 'backend-disabled',
              status: 501,
              source: 'gateway',
              detail: 'atomic_rename_unsupported',
            });
        });
      }
      return { ok: true, path: '/srv/beta-new' };
    },
  };

  driver.render(React.createElement(ProjectDirectoryPicker, props));
  await new Promise((r) => setImmediate(r));
  let tree = driver.render(React.createElement(ProjectDirectoryPicker, props));

  // Start rename on alpha and submit (deferred)
  driver.findByProp(tree, 'data-dir-rename', '/srv/alpha').props.onClick();
  tree = driver.render(React.createElement(ProjectDirectoryPicker, props));
  driver.findByTestId(tree, 'dir-picker-rename-input').props.onChange({ currentTarget: { value: 'alpha-2' } });
  tree = driver.render(React.createElement(ProjectDirectoryPicker, props));
  const pendingAlpha = driver.findByTestId(tree, 'dir-picker-rename-confirm').props.onClick();
  await new Promise((r) => setImmediate(r));
  tree = driver.render(React.createElement(ProjectDirectoryPicker, props));

  // While alpha is busy, click beta rename trigger on the SAME gateway/profile
  const betaBtn = driver.findByProp(tree, 'data-dir-rename', '/srv/beta');
  assert.ok(betaBtn);
  const betaDisabled = betaBtn.props.disabled === true;
  if (!betaDisabled) {
    betaBtn.props.onClick();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, props));
  }
  resolveAlpha();
  await pendingAlpha;
  tree = driver.render(React.createElement(ProjectDirectoryPicker, props));

  if (!betaDisabled) {
    // If beta edit was allowed to start, alpha's late 501 MUST NOT render a notice while editing beta
    assert.equal(
      driver.findByTestId(tree, 'dir-picker-capability-notice'),
      null,
      'late alpha 501 must NOT render notice on beta edit',
    );
  } else {
    // Or beta edit start is strictly disabled while alpha is busy
    assert.equal(betaDisabled, true);
  }
});

test('Codex P2-3 (UI): rendered CapabilityNotice strips ip:2001:db8::1, localhost:9119, and /data/user/0/skills in zh-CN & en-US', () => {
  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    for (const raw of [
      'Revoked ip:2001:db8::1',
      'Revoked by localhost:9119',
      'Revoked by /data/user/0/skills',
    ]) {
      const classified = classifySkillsRpcError({ code: -32000, message: raw }, lang);
      const fb = buildSkillsCapabilityNotice(classified, {
        gatewayId: 'gw-live',
        currentVersion: '1.1.2',
      });
      const html = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: fb }));
      assert.ok(!html.includes('2001:db8::1'), `${locale} leaked IPv6: ${html}`);
      assert.ok(!html.includes('localhost'), `${locale} leaked localhost: ${html}`);
      assert.ok(!html.includes('/data/user/0/skills'), `${locale} leaked POSIX path: ${html}`);
    }
  }
});

test('Test-Case Review P1-GAP-01: mounted SkillInstallDialog (Desktop & Mobile) preserves query draft, avoids stale gatewayId/version closure, and MobileBotSubpagePanel forwards real gatewayId/version', async () => {
  setLocale('en-US');

  // 1. SkillInstallDialog: switching gatewayId/gatewayVersion must NOT leave stale closure in runSearch
  for (const presentation of ['dialog', 'page']) {
    const driver = createHookDriver();
    let searchMode = 'ok';
    const makeDialogProps = (gatewayId, gatewayVersion) => ({
      open: true,
      presentation,
      pageDensity: presentation === 'page' ? 'mobile' : 'desktop',
      gatewayId,
      gatewayVersion,
      targetProfile: 'work',
      installedNames: new Set(),
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: async (_profile, query) => {
        if (searchMode === 'deprecated') {
          return {
            ok: false,
            skillsError: classifySkillsRpcError(
              { code: 4000, message: 'Hermes no longer sources skills from skills.sh' },
              'en',
            ),
          };
        }
        return {
          ok: true,
          data: {
            rows: [
              {
                name: 'revoked-skill',
                identifier: 'official/revoked-skill',
                description: `Result for ${query}`,
                source: 'official',
              },
            ],
            page: 1,
            totalPages: 1,
            total: 1,
          },
        };
      },
      onInstallSkill: async () => ({
        ok: false,
        skillsError: classifySkillsRpcError({ code: -32000, message: 'skill_revoked by policy' }, 'en'),
      }),
    });

    // Mount on gw-old (0.22.5)
    driver.render(React.createElement(SkillInstallDialog, makeDialogProps('gw-old', '0.22.5')));
    await new Promise((r) => setImmediate(r));
    let tree = driver.render(React.createElement(SkillInstallDialog, makeDialogProps('gw-old', '0.22.5')));

    // Type query draft 'skills.sh' and switch props to gw-new (1.1.2)
    const searchInput = driver.findByType(tree, 'input');
    assert.ok(searchInput, `${presentation}: search input must exist`);
    searchInput.props.onChange({ target: { value: 'skills.sh' }, currentTarget: { value: 'skills.sh' } });
    tree = driver.render(React.createElement(SkillInstallDialog, makeDialogProps('gw-new', '1.1.2')));

    // Submit search with deprecated error -> notice MUST reflect gw-new (NOT stale gw-old!) AND keep query draft!
    searchMode = 'deprecated';
    const form = driver.findByType(tree, 'form');
    assert.ok(form, `${presentation}: search form must exist`);
    await form.props.onSubmit({ preventDefault() {} });
    await new Promise((r) => setImmediate(r));
    tree = driver.render(React.createElement(SkillInstallDialog, makeDialogProps('gw-new', '1.1.2')));

    const notice = driver.findByTestId(tree, 'skill-hub-capability-notice');
    assert.ok(notice, `${presentation}: deprecated hub notice must render`);
    assert.equal(
      notice.props['data-gateway-id'],
      'gw-new',
      `${presentation}: runSearch MUST NOT use stale gatewayId closure`,
    );
    const inputAfter = driver.findByType(tree, 'input');
    assert.equal(inputAfter.props.value, 'skills.sh', `${presentation}: query draft must be preserved`);
  }

  // 2. MobileBotSubpagePanel forwards real gatewayId & gatewayVersion to BotCapabilityWorkbench
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-mob-real', { verified: true, rawVersion: '1.1.2' });
  const mobDriver = createHookDriver();
  const mobTree = mobDriver.render(
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'skills',
      settingsSnapshot: {
        isOpen: true,
        section: 'bots',
        selectedGatewayId: 'gw-mob-real',
        selectedGatewayCapabilityProfile: store.getProfile('gw-mob-real'),
        gateways: [
          {
            id: 'gw-mob-real',
            name: 'MobileGW',
            url: 'https://mob.example',
            status: 'connected',
            version: '1.1.2',
            enabled: true,
          },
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
        onSearchSkillsHub: async () => ({
          ok: false,
          skillsError: classifySkillsRpcError({ code: 4000, message: 'skills.sh deprecated' }, 'en'),
        }),
      },
      onBack: () => {},
      onOpenBotChat: () => {},
      onOpenProviders: () => {},
    }),
  );

  // Open install page inside MobileBotSubpagePanel -> trigger search -> notice must carry gw-mob-real!
  const installTrigger = mobDriver.findByTestId(mobTree, 'bot-skill-install-btn');
  assert.ok(installTrigger, 'MobileBotSubpagePanel skills workbench must render install trigger');
  installTrigger.props.onClick();
  const openedTree = mobDriver.render(
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'skills',
      settingsSnapshot: {
        isOpen: true,
        section: 'bots',
        selectedGatewayId: 'gw-mob-real',
        selectedGatewayCapabilityProfile: store.getProfile('gw-mob-real'),
        gateways: [
          {
            id: 'gw-mob-real',
            name: 'MobileGW',
            url: 'https://mob.example',
            status: 'connected',
            version: '1.1.2',
            enabled: true,
          },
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
        onSearchSkillsHub: async () => ({
          ok: false,
          skillsError: classifySkillsRpcError({ code: 4000, message: 'skills.sh deprecated' }, 'en'),
        }),
      },
      onBack: () => {},
      onOpenBotChat: () => {},
      onOpenProviders: () => {},
    }),
  );
  await new Promise((r) => setImmediate(r));
  const afterSearch = mobDriver.render(
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'skills',
      settingsSnapshot: {
        isOpen: true,
        section: 'bots',
        selectedGatewayId: 'gw-mob-real',
        selectedGatewayCapabilityProfile: store.getProfile('gw-mob-real'),
        gateways: [
          {
            id: 'gw-mob-real',
            name: 'MobileGW',
            url: 'https://mob.example',
            status: 'connected',
            version: '1.1.2',
            enabled: true,
          },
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
        onSearchSkillsHub: async () => ({
          ok: false,
          skillsError: classifySkillsRpcError({ code: 4000, message: 'skills.sh deprecated' }, 'en'),
        }),
      },
      onBack: () => {},
      onOpenBotChat: () => {},
      onOpenProviders: () => {},
    }),
  );
  const mobNotice = mobDriver.findByTestId(afterSearch, 'skill-hub-capability-notice');
  assert.ok(mobNotice, 'MobileBotSubpagePanel skill install must render capability notice');
  assert.equal(
    mobNotice.props['data-gateway-id'],
    'gw-mob-real',
    'MobileBotSubpagePanel MUST forward real gatewayId (never default)',
  );
  void openedTree;
});

test('Test-Case Review P1-GAP-03: MobileGatewayListCard renders all 3 localized WS handshake rejection notices with zero raw WS_* codes in zh-CN & en-US', () => {
  const decisions = [
    {
      id: 'gw-m-origin',
      cause: 'origin-rejected',
      diagnosticCode: 'WS_ORIGIN_REJECTED',
      shouldStopAutoReconnect: true,
      shouldPromptReLogin: false,
      shouldPromptLaunchToken: false,
      shouldNotSendPasswordLogin: true,
      preserveDrafts: true,
      isHandshakeRejection: true,
      shouldRetryOnce: false,
      shouldRefreshWsTicket: false,
    },
    {
      id: 'gw-m-launch',
      cause: 'loopback-launch-credential-missing',
      diagnosticCode: 'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED',
      shouldStopAutoReconnect: true,
      shouldPromptReLogin: false,
      shouldPromptLaunchToken: true,
      shouldNotSendPasswordLogin: true,
      preserveDrafts: true,
      isHandshakeRejection: true,
      shouldRetryOnce: false,
      shouldRefreshWsTicket: false,
    },
    {
      id: 'gw-m-ticket',
      cause: 'gated-ticket-expired',
      diagnosticCode: 'WS_TICKET_REFRESH_REJECTED',
      shouldStopAutoReconnect: true,
      shouldPromptReLogin: true,
      shouldPromptLaunchToken: false,
      shouldNotSendPasswordLogin: false,
      preserveDrafts: true,
      isHandshakeRejection: true,
      shouldRetryOnce: false,
      shouldRefreshWsTicket: false,
    },
  ];

  for (const locale of ['zh-CN', 'en-US']) {
    setLocale(locale);
    const html = renderToStaticMarkup(
      React.createElement(MobileGatewayListCard, {
        gateways: decisions.map((d) => ({
          id: d.id,
          name: d.id,
          url: 'http://127.0.0.1:9119',
          status: 'offline',
          enabled: true,
          handshakeRejection: d,
        })),
        optimisticEnabled: {},
        canToggleEnabled: true,
        onSelectGateway: () => {},
        onToggleEnabled: () => {},
        renderRecoveryAction: () => null,
        gatewayFeedback: (s) => s,
      }),
    );
    for (const d of decisions) {
      assert.ok(
        html.includes(`data-testid="gateway-handshake-notice-${d.id}"`),
        `${locale}: MobileGatewayListCard must render notice for ${d.id}`,
      );
      assert.ok(!html.includes(d.diagnosticCode), `${locale}: raw code ${d.diagnosticCode} leaked in MobileGatewayListCard`);
    }
  }
});

test('Test-Case Review P1-GAP-04 & P2-04: ProjectDirectoryPicker preserves draft across all 4 capability verdicts, retains notice on recovery failure, and obeys Owner UX (entries visible on v0.22.5 without header version badges)', async () => {
  setLocale('en-US');
  const errorScenarios = [
    {
      label: '501 denied',
      res: { ok: false, error: 'FS_RENAME_UNSUPPORTED_BACKEND', code: 'FS_RENAME_DENIED', capabilityReason: 'backend-disabled', status: 501 },
    },
    {
      label: 'pending',
      res: { ok: false, error: 'FS_RENAME_PENDING', code: 'FS_RENAME_PENDING', capabilityReason: 'backend-disabled' },
    },
    {
      label: 'unknown',
      res: { ok: false, error: 'FS_RENAME_CAPABILITY_UNKNOWN', code: 'FS_RENAME_UNKNOWN', capabilityReason: 'auth-or-unknown' },
    },
    {
      label: 'relay-blocked',
      res: { ok: false, error: 'Relay blocked', status: 403, source: 'relay', capabilityReason: 'relay-blocked' },
    },
  ];

  for (const sc of errorScenarios) {
    const driver = createHookDriver();
    let refreshCalls = 0;
    let refreshOutcome = { ok: false, message: 'Still unreachable' };
    const makeProps = () => ({
      value: '/srv/alpha',
      isConnected: true,
      variant: 'desktop',
      gatewayId: 'gw-ux',
      profileName: 'work',
      onSelectPath: () => {},
      onBrowse: async () => ({
        ok: true,
        currentPath: '/srv',
        rootPath: '/srv',
        source: 'remote_gateway',
        canCreate: true,
        canRename: true,
        entries: [{ name: 'alpha', path: '/srv/alpha' }],
      }),
      onRenameDirectory: async () => sc.res,
      onRefreshCapabilityStatus: async () => {
        refreshCalls += 1;
        return refreshOutcome;
      },
    });
    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    await new Promise((r) => setImmediate(r));
    let tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    driver.findByProp(tree, 'data-dir-rename', '/srv/alpha').props.onClick();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    driver.findByTestId(tree, 'dir-picker-rename-input').props.onChange({ currentTarget: { value: 'keep-my-draft' } });
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    await driver.findByTestId(tree, 'dir-picker-rename-confirm').props.onClick();
    tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

    assert.ok(driver.findByTestId(tree, 'dir-picker-capability-notice'), `${sc.label}: notice must render`);
    assert.equal(
      driver.findByTestId(tree, 'dir-picker-rename-input')?.props?.value,
      'keep-my-draft',
      `${sc.label}: rename draft MUST be preserved`,
    );

    // For pending (retry action): test recovery failure preserves notice, then recovery success clears it
    if (sc.label === 'pending') {
      const actionBtn = driver.findByTestId(tree, 'dir-picker-capability-notice-action');
      assert.ok(actionBtn, 'pending notice must have retry action button');
      await actionBtn.props.onClick();
      await new Promise((r) => setImmediate(r));
      tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
      assert.equal(refreshCalls, 1);
      assert.ok(
        driver.findByTestId(tree, 'dir-picker-capability-notice'),
        'failed recovery MUST preserve capability notice instead of silently hiding it',
      );
      refreshOutcome = { ok: true };
      await driver.findByTestId(tree, 'dir-picker-capability-notice-action').props.onClick();
      await new Promise((r) => setImmediate(r));
      tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
      assert.equal(driver.findByTestId(tree, 'dir-picker-capability-notice'), null, 'successful recovery clears notice');
    }
  }

  // Owner UX rule: on v0.22.5 gateway, GatewaySettingsPanel has zero permanent low-version header badges
  const oldStore = createGatewayCapabilityStore();
  oldStore.applyStatusSnapshot('gw-0225', { verified: true, rawVersion: '0.22.5' });
  const panelHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: {
        isOpen: true,
        section: 'gateway',
        gateway: { url: 'https://old.example', status: 'connected', latencyMs: 12 },
        gateways: [{ id: 'gw-0225', name: 'OldGW', url: 'https://old.example', status: 'connected', version: '0.22.5', enabled: true }],
        selectedGatewayId: 'gw-0225',
        selectedGatewayCapabilityProfile: oldStore.getProfile('gw-0225'),
      },
      actions: {
        onSelectSettingsGateway: () => {},
        onSaveGateway: async () => ({ ok: true }),
        onRemoveGateway: async () => ({ ok: true }),
        onToggleGateway: async () => ({ ok: true }),
        onConnectGateway: async () => {},
        onDisconnectGateway: async () => {},
        onTestGateway: async () => ({ ok: true }),
      },
      gateway: {
        draft: { url: 'https://old.example', username: '', password: '' },
        onChange: () => {},
      },
    }),
  );
  assert.ok(!panelHtml.includes('capability-notice'), 'v0.22.5 gateway header must NOT show permanent low-version banner');
  assert.ok(!panelHtml.includes('hermes update'), 'v0.22.5 gateway header must NOT clutter with permanent upgrade hint');
});
