/**
 * Subtask 1B Round 3 regression tests — UI Scope A->B async notice isolation & IPv4/IPv6 sanitization
 * (R2-2, R2-7)
 * (packages/ui/__tests__/compat-1b-round3-ui.test.mjs)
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
  ProjectDirectoryPicker,
  setLocale,
} from '../dist/index.js';
import { buildSkillsCapabilityNotice } from '../dist/components-react/settings/SkillInstallDialog.js';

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

test('R2-2: late ProjectDirectoryPicker async failure on Scope A (gw-work) NEVER leaks notice or error onto Scope B', async () => {
  setLocale('en-US');
  const driver = createHookDriver();
  let resolveRenameA;

  const makeProps = (gatewayId, profileName) => ({
    value: '/srv/alpha',
    isConnected: true,
    variant: 'desktop',
    gatewayId,
    profileName,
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
    onRenameDirectory: async () =>
      await new Promise((resolve) => {
        resolveRenameA = () =>
          resolve({
            ok: false,
            error: 'FS_RENAME_UNSUPPORTED_BACKEND',
            code: 'FS_RENAME_DENIED',
            capabilityReason: 'backend-disabled',
            status: 501,
            source: 'gateway',
            detail: 'atomic_rename_unsupported',
          });
      }),
  });

  // 1. Mount Scope A (gw-work / work) and start async rename
  driver.render(React.createElement(ProjectDirectoryPicker, makeProps('gw-work', 'work')));
  await new Promise((r) => setImmediate(r));
  let tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps('gw-work', 'work')));

  const renameBtn = driver.findByProp(tree, 'data-dir-rename', '/srv/alpha');
  assert.ok(renameBtn);
  renameBtn.props.onClick();
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps('gw-work', 'work')));
  const renameInput = driver.findByTestId(tree, 'dir-picker-rename-input');
  renameInput.props.onChange({ currentTarget: { value: 'alpha-v2' } });
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps('gw-work', 'work')));
  const confirmBtn = driver.findByTestId(tree, 'dir-picker-rename-confirm');
  const pendingCommit = confirmBtn.props.onClick();
  await new Promise((r) => setImmediate(r));

  // 2. Switch picker to Scope B (gw-other / default) while Scope A rename is still in-flight
  driver.render(React.createElement(ProjectDirectoryPicker, makeProps('gw-other', 'default')));
  await new Promise((r) => setImmediate(r));
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps('gw-other', 'default')));

  // 3. Now Scope A's rename fails late
  resolveRenameA();
  await pendingCommit;
  await new Promise((r) => setImmediate(r));
  tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps('gw-other', 'default')));

  const leakedNotice = driver.findByTestId(tree, 'dir-picker-capability-notice');
  const leakedError = driver.findByTestId(tree, 'dir-picker-error');
  assert.equal(leakedNotice, null, 'Scope A late capability notice MUST NOT leak onto Scope B');
  assert.equal(leakedError, null, 'Scope A late error MUST NOT leak onto Scope B');
});

test('R2-7: CapabilityNotice and buildSkillsCapabilityNotice NEVER render bare IPv4 or IPv6 addresses in zh-CN & en-US', () => {
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-prod-1', { verified: true, rawVersion: '1.1.2' });

  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    for (const rawMsg of [
      'Revoked by 10.12.13.14',
      'Revoked by 2001:db8::1',
      'Revoked by [::1]:8080',
    ]) {
      const classified = classifySkillsRpcError({ code: -32000, message: rawMsg }, lang);
      const feedback = buildSkillsCapabilityNotice(classified, {
        gatewayId: 'gw-prod-1',
        gatewayVersion: '1.1.2',
        capabilityProfile: store.getProfile('gw-prod-1'),
      });
      assert.ok(feedback);
      const html = renderToStaticMarkup(
        React.createElement(CapabilityNotice, { feedback, density: 'desktop' }),
      );
      assert.ok(!html.includes('10.12.13.14'), `${locale} rendered IPv4 leak: ${html}`);
      assert.ok(!html.includes('2001:db8::1'), `${locale} rendered IPv6 leak: ${html}`);
      assert.ok(!html.includes('::1'), `${locale} rendered loopback IPv6 leak: ${html}`);
    }
  }
});
