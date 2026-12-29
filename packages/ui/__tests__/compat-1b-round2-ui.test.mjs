/**
 * Subtask 1B Round 2 regression tests — UI public entrypoints (P1-3, P1-6, P2-12, P2-13, P2-14)
 * (packages/ui/__tests__/compat-1b-round2-ui.test.mjs)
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
  mapDirectoryErrorToCapabilityFeedback,
  setLocale,
} from '../dist/index.js';
import { buildSkillsCapabilityNotice } from '../dist/components-react/settings/SkillInstallDialog.js';
import { gatewayFeedback } from '../dist/i18n/gatewayFeedback.js';

function createHookDriver() {
  const slots = new Map();
  let pendingEffects = [];
  function resolve(node, key = 'root') {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    const elType = node.type;
    if (typeof elType === 'symbol') {
      return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) } };
    }
    const innerType = elType?.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    const compFn =
      innerType?.$$typeof === Symbol.for('react.forward_ref')
        ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
        : typeof innerType === 'function'
          ? innerType
          : null;
    if (compFn) {
      let slot = slots.get(key);
      if (!slot) {
        slot = { states: [], refs: [], memos: [], effects: [] };
        slots.set(key, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      let eIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      const scheduleEffect = (fn, deps) => {
        const idx = eIdx++;
        if (idx >= slot.effects.length) slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        const entry = slot.effects[idx];
        const changed =
          !entry.hasRun ||
          deps === undefined ||
          entry.deps === undefined ||
          deps.length !== entry.deps.length ||
          deps.some((d, i) => !Object.is(d, entry.deps[i]));
        if (changed) {
          pendingEffects.push(() => {
            if (typeof entry.cleanup === 'function') entry.cleanup();
            entry.deps = deps;
            entry.hasRun = true;
            entry.cleanup = fn();
          });
        }
      };
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [slot.states[idx], (n) => { slot.states[idx] = typeof n === 'function' ? n(slot.states[idx]) : n; }];
        },
        useReducer(r, i, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(init ? init(i) : i);
          return [slot.states[idx], (a) => { slot.states[idx] = r(slot.states[idx], a); }];
        },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(f, d) {
          const idx = mIdx++;
          if (idx >= slot.memos.length || !d || !slot.memos[idx].deps || d.some((x, i) => !Object.is(x, slot.memos[idx].deps[i]))) {
            slot.memos[idx] = { value: f(), deps: d };
          }
          return slot.memos[idx].value;
        },
        useCallback: (cb) => cb,
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useImperativeHandle() {},
        useTransition: () => [false, (fn) => fn()],
        useDeferredValue: (v) => v,
        use: (u) => u?._currentValue,
        useDebugValue() {},
        useId: () => `id-${key}`,
        useContext: (c) => c?._currentValue,
      };
      try {
        return resolve(compFn(node.props), `${key}.${compFn.name || 'fn'}`);
      } finally {
        internals.H = prevH;
      }
    }
    if (node.props && 'children' in node.props) {
      return { ...node, props: { ...node.props, children: resolve(node.props.children, `${key}.${String(elType)}`) } };
    }
    return node;
  }
  function findByProp(tree, propName, propValue) {
    if (!tree || typeof tree !== 'object') return null;
    if (Array.isArray(tree)) {
      for (const item of tree) {
        const hit = findByProp(item, propName, propValue);
        if (hit) return hit;
      }
      return null;
    }
    if (tree.props?.[propName] === propValue) return tree;
    return findByProp(tree.props?.children, propName, propValue);
  }
  function findByTestId(tree, id) {
    return findByProp(tree, 'data-testid', id);
  }
  return {
    render(el) {
      pendingEffects = [];
      const tree = resolve(el);
      const run = pendingEffects;
      pendingEffects = [];
      for (const fn of run) fn();
      return tree;
    },
    findByProp,
    findByTestId,
  };
}

test('P1-3: ProjectDirectoryPicker recovery triggers real reauth/status refresh (not just re-list) and preserves rename draft across disconnect/reconnect', async () => {
  setLocale('en-US');
  const driver = createHookDriver();
  let browseCalls = 0;
  let reauthCalls = 0;
  let refreshCalls = 0;

  const makeProps = (overrides = {}) => ({
    value: '/srv/alpha',
    isConnected: true,
    variant: 'desktop',
    gatewayId: 'gw-work',
    profileName: 'work',
    onSelectPath: () => {},
    onBrowse: async () => {
      browseCalls += 1;
      return {
        ok: true,
        currentPath: '/srv',
        rootPath: '/srv',
        source: 'remote_gateway',
        canCreate: true,
        canRename: true,
        entries: [{ name: 'alpha', path: '/srv/alpha' }],
      };
    },
    onRenameDirectory: async () => ({
      ok: false,
      error: 'FS_RENAME_CAPABILITY_UNKNOWN',
      code: 'FS_RENAME_UNKNOWN',
      capabilityReason: 'auth-or-unknown',
    }),
    onReauthenticateGateway: async () => {
      reauthCalls += 1;
      return { ok: true };
    },
    onRefreshCapabilityStatus: async () => {
      refreshCalls += 1;
      return { ok: true };
    },
    ...overrides,
  });

  // Initial mount & browse
  driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  await new Promise((r) => setImmediate(r));
  let tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  assert.equal(browseCalls, 1);

  // Start rename, type new name, submit -> gets FS_RENAME_UNKNOWN notice while keeping typed draft
  const renameBtn = driver.findByProp(tree, 'data-dir-rename', '/srv/alpha');
  assert.ok(renameBtn, 'rename trigger must exist');
  renameBtn.props.onClick();
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  const renameInput = driver.findByTestId(tree, 'dir-picker-rename-input');
  assert.ok(renameInput, 'inline rename input must exist');
  renameInput.props.onChange({ currentTarget: { value: 'alpha-new' } });
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  const confirmBtn = driver.findByTestId(tree, 'dir-picker-rename-confirm');
  await confirmBtn.props.onClick();
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));

  const notice = driver.findByTestId(tree, 'dir-picker-capability-notice');
  assert.ok(notice, 'capability notice must render on FS_RENAME_UNKNOWN');
  assert.equal(notice.props['data-gateway-id'], 'gw-work', 'notice must be bound to actual gatewayId');

  // Pressing "Sign in again" MUST call real onReauthenticateGateway (NOT just re-list)
  const actionBtn = driver.findByTestId(tree, 'dir-picker-capability-notice-action');
  assert.ok(actionBtn);
  await actionBtn.props.onClick();
  assert.equal(reauthCalls, 1, 'Sign in again must invoke real onReauthenticateGateway');

  // Disconnect and reconnect must preserve the typed rename draft 'alpha-new'
  driver.render(React.createElement(ProjectDirectoryPicker, makeProps({ isConnected: false })));
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps({ isConnected: true })));
  await new Promise((r) => setImmediate(r));
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps({ isConnected: true })));
  const draftInputAfterReconnect = driver.findByTestId(tree, 'dir-picker-rename-input');
  assert.ok(draftInputAfterReconnect, 'rename draft input must survive disconnect/reconnect');
  assert.equal(draftInputAfterReconnect.props.value, 'alpha-new');
  assert.equal(refreshCalls, 0);
});

test('P1-6: gatewayFeedback & GatewaySettingsPanel localize all 3 WS handshake rejection diagnostics without raw codes in zh-CN & en-US', () => {
  const codes = [
    'WS_ORIGIN_REJECTED',
    'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED',
    'WS_TICKET_REFRESH_REJECTED',
  ];

  for (const locale of ['zh-CN', 'en-US']) {
    setLocale(locale);
    for (const code of codes) {
      const formatted = gatewayFeedback(code);
      assert.notEqual(formatted, code, `${locale}: gatewayFeedback must never return raw ${code}`);
      assert.doesNotMatch(formatted, /^WS_[A-Z_]+$/);
    }

    // Origin rejection must NEVER tell user to paste a token
    const originText = gatewayFeedback('WS_ORIGIN_REJECTED');
    assert.doesNotMatch(originText, /token|令牌/i);
    assert.match(originText, /Origin|代理|proxy/i);

    // Loopback launch must mention Launch Link / Session Token and NEVER tell user to enter password
    const loopbackText = gatewayFeedback('WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED');
    assert.match(loopbackText, /Launch Link|Session Token|启动链接|会话令牌/i);
    assert.doesNotMatch(loopbackText, /password-login/i);

    // Render GatewaySettingsPanel with a rejected gateway item
    const html = renderToStaticMarkup(
      React.createElement(GatewaySettingsPanel, {
        snapshot: {
          selectedGatewayId: 'gw-origin',
          gateways: [
            {
              id: 'gw-origin',
              name: 'Local Gateway',
              url: 'http://127.0.0.1:9119',
              enabled: true,
              status: 'offline',
              error: 'WS_ORIGIN_REJECTED',
              handshakeRejection: {
                isHandshakeRejection: true,
                cause: 'origin-rejected',
                shouldRetryOnce: false,
                shouldRefreshWsTicket: false,
                shouldStopAutoReconnect: true,
                shouldPromptReLogin: false,
                shouldPromptLaunchToken: false,
                shouldNotSendPasswordLogin: true,
                preserveDrafts: true,
                diagnosticCode: 'WS_ORIGIN_REJECTED',
              },
            },
          ],
          busy: false,
        },
        actions: {
          onSelectGateway: () => {},
          onConnectGatewayInstance: async () => {},
          onDisconnectGatewayInstance: () => {},
        },
        gateway: {
          draft: { url: 'http://127.0.0.1:9119', username: '', password: '' },
          onChange: () => {},
        },
      }),
    );
    const visibleText = html.replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(visibleText, /WS_ORIGIN_REJECTED/, `${locale}: panel must never display raw WS_ORIGIN_REJECTED`);
    assert.match(visibleText, /Origin|代理|proxy/i);
  }
});

test('P2-12: ProjectDirectoryPicker mapper delegates to resolveCapabilityFeedback (Relay 403 -> relay-blocked) & CapabilityNotice never mislabels upgrade-guide as Refresh status', () => {
  setLocale('en-US');
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-relay', {
    verified: true,
    rawVersion: '1.1.2',
    transportKind: 'relay',
    fsRename: true,
    profile: 'work',
  });

  const relayFb = mapDirectoryErrorToCapabilityFeedback('HTTP 403', {
    status: 403,
    source: 'relay',
    detail: 'Relay sidecar policy blocked',
    gatewayId: 'gw-relay',
    profileName: 'work',
    capabilityProfile: store.getProfile('gw-relay'),
  });
  assert.ok(relayFb);
  assert.equal(relayFb.reason, 'relay-blocked');
  assert.equal(relayFb.gatewayId, 'gw-relay');

  // CapabilityNotice with actionKind='upgrade-guide' must NOT render label "Refresh status"
  const html = renderToStaticMarkup(
    React.createElement(CapabilityNotice, {
      feedback: {
        capabilityId: 'promptSubmitReplyTo',
        gatewayId: 'gw-old',
        reason: 'low-gateway-version',
        currentVersion: '1.0.7',
        minRequiredVersion: '1.1.0',
        upgradeHint: 'hermes update',
        titleKey: 'capability.lowVersionTitle',
        bodyKey: 'capability.lowVersionBody',
        actionKind: 'upgrade-guide',
        preserveDrafts: true,
        message: 'Requires v1.1.0+',
      },
      onAction: () => {},
    }),
  );
  const text = html.replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(text, /Refresh status/i, 'upgrade-guide button must not be labeled Refresh status');
});

test('P2-13 & P2-14: buildSkillsCapabilityNotice uses real gateway/version, never invents v1.1.2+ on -32601, and strips raw URLs in zh-CN & en-US', () => {
  // P2-13: -32601 on 0.22.5 or 1.0.7 must pass real gatewayId/version and NOT invent v1.1.2+
  const rpcErr = classifySkillsRpcError({ code: -32601, message: 'Method not found: skills.manage' }, 'en');
  const notice = buildSkillsCapabilityNotice(rpcErr, {
    gatewayId: 'gw-prod-1',
    currentVersion: '1.0.7',
  });
  assert.ok(notice);
  assert.equal(notice.gatewayId, 'gw-prod-1');
  assert.equal(notice.currentVersion, '1.0.7');
  assert.notEqual(notice.minRequiredVersion, '1.1.2', 'skills.manage -32601 must NEVER invent minRequiredVersion 1.1.2');
  assert.notEqual(notice.capabilityId, 'skillsRevoked');

  setLocale('en-US');
  const renderedRpc = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: notice })).replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(renderedRpc, /v1\.1\.2/i);

  // P2-14: URL-bearing revoked rejection must NEVER render raw URL or host in visible notice text
  for (const [locale, lang] of [['zh-CN', 'zh'], ['en-US', 'en']]) {
    setLocale(locale);
    const revoked = classifySkillsRpcError(
      { code: -32000, message: 'Revoked by https://private.example/hidden' },
      lang,
    );
    const revokedNotice = buildSkillsCapabilityNotice(revoked, {
      gatewayId: 'gw-prod-1',
      currentVersion: '1.1.2',
    });
    assert.ok(revokedNotice);
    const rendered = renderToStaticMarkup(
      React.createElement(CapabilityNotice, { feedback: revokedNotice }),
    ).replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(rendered, /https?:\/\//i, `${locale}: visible notice must never expose URL`);
    assert.doesNotMatch(rendered, /private\.example/i, `${locale}: visible notice must never expose hostname`);
  }
});
