import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UpdatePanel, setLocale } from '../dist/index.js';
import { SettingsModal } from '../dist/components-react/settings/SettingsModal.js';
import { MobileSettingsPage } from '../dist/components-react/mobile/MobileSettingsPage.js';

function createReactHookDriver() {
  const slots = new Map();

  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    }
    if (typeof node !== 'object') return node;

    const elType = node.type;
    if (typeof elType === 'symbol') {
      return {
        ...node,
        props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) },
      };
    }
    if (
      elType &&
      typeof elType === 'object' &&
      (elType.$$typeof === Symbol.for('react.context') || elType.$$typeof === Symbol.for('react.provider'))
    ) {
      const ctx = elType._context ?? elType;
      const prevVal = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return {
          ...node,
          props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) },
        };
      } finally {
        ctx._currentValue = prevVal;
      }
    }

    const innerType =
      elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo')
        ? elType.type
        : elType;
    const compFn =
      innerType && typeof innerType === 'object' && innerType.$$typeof === Symbol.for('react.forward_ref')
        ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
        : typeof innerType === 'function'
          ? innerType
          : null;

    if (compFn) {
      let slot = slots.get(key);
      if (!slot) {
        slot = { states: [], refs: [], memos: [] };
        slots.set(key, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [
            slot.states[idx],
            (next) => {
              slot.states[idx] = typeof next === 'function' ? next(slot.states[idx]) : next;
            },
          ];
        },
        useReducer(reducer, initialArg, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(init ? init(initialArg) : initialArg);
          return [
            slot.states[idx],
            (action) => {
              slot.states[idx] = reducer(slot.states[idx], action);
            },
          ];
        },
        useImperativeHandle() {},
        useTransition() {
          return [false, (fn) => fn()];
        },
        useDeferredValue(val) {
          return val;
        },
        use(usable) {
          return usable?._currentValue;
        },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(factory, deps) {
          const idx = mIdx++;
          if (idx >= slot.memos.length) {
            slot.memos.push({ value: factory(), deps });
          } else {
            const prev = slot.memos[idx];
            const changed = !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
            if (changed) slot.memos[idx] = { value: factory(), deps };
          }
          return slot.memos[idx].value;
        },
        useCallback(cb) {
          return cb;
        },
        useEffect() {},
        useLayoutEffect() {},
        useInsertionEffect() {},
        useDebugValue() {},
        useId() {
          return `id-${key}`;
        },
        useContext(ctx) {
          return ctx?._currentValue;
        },
        useSyncExternalStore(_sub, getSnap) {
          return getSnap();
        },
      };
      let rendered;
      try {
        rendered = compFn(node.props);
      } finally {
        internals.H = prevH;
      }
      return resolve(rendered, `${key}.child`);
    }

    if (node.props && node.props.children !== undefined) {
      return {
        ...node,
        props: { ...node.props, children: resolve(node.props.children, `${key}.el`) },
      };
    }
    return node;
  }

  return {
    mount(renderFn) {
      return resolve(renderFn(), 'root');
    },
  };
}

function findElements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children) {
    findElements(node.props.children, predicate, out);
  }
  return out;
}

test('UpdatePanel renders idle, checking, up-to-date, available with forceUpdate & notes, downloading, downloaded, iOS sideload, and error states', () => {
  setLocale('zh-CN');

  const idleHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      actions: { onCheckForUpdates: () => {} },
    }),
  );
  assert.match(idleHtml, /settings-update-check-btn/);
  assert.match(idleHtml, /检查更新/);

  const availHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'available',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-nsis',
        canAutoInstall: true,
        latestVersion: '0.3.0',
        forceUpdate: true,
        combinedNotesMarkdown: '## v0.3.0\n- Auto update notes',
        downloadUrl: 'https://github.com/heyhongbro/hermes-flux/releases/download/v0.3.0/setup.exe',
      },
      actions: {
        onCheckForUpdates: () => {},
        onDownloadUpdate: () => {},
      },
    }),
  );
  assert.match(availHtml, /settings-update-force-banner/);
  assert.match(availHtml, /settings-update-notes/);
  assert.match(availHtml, /Auto update notes/);
  assert.match(availHtml, /settings-update-download-btn/);

  const portableHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'available',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-portable',
        canAutoInstall: false,
        latestVersion: '0.3.0',
        downloadUrl: 'https://github.com/heyhongbro/hermes-flux/releases/download/v0.3.0/portable.exe',
      },
      actions: {
        onOpenUpdateUrl: () => {},
      },
    }),
  );
  assert.match(portableHtml, /settings-update-open-url-btn/);

  const downloadingHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'downloading',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-nsis',
        canAutoInstall: true,
        downloadPercent: 55,
      },
    }),
  );
  assert.match(downloadingHtml, /55%/);

  const downloadedHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'downloaded',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-nsis',
        canAutoInstall: true,
        latestVersion: '0.3.0',
      },
      actions: { onInstallUpdate: () => {} },
    }),
  );
  assert.match(downloadedHtml, /settings-update-install-btn/);

  setLocale('en-US');
  const checkingHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: { status: 'checking', currentVersion: '0.1.0', platformKey: 'mac-arm64-zip', canAutoInstall: true },
      actions: { onCheckForUpdates: () => {} },
    }),
  );
  assert.match(checkingHtml, /Checking for updates/);
  const iosHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'available',
        currentVersion: '0.1.0',
        platformKey: 'ios-ipa',
        canAutoInstall: false,
        latestVersion: '0.3.0',
        downloadUrl: 'https://github.com/heyhongbro/hermes-flux/releases/download/v0.3.0/app.ipa',
        altStoreSourceUrl: 'https://flux.example.com/updates/stable/altstore-source.json',
      },
      actions: {
        onOpenUpdateUrl: () => {},
        onCopyAltStoreSource: () => {},
      },
    }),
  );
  assert.match(iosHtml, /settings-update-altstore-btn/);
  assert.match(iosHtml, /settings-update-copy-source-btn/);

  const upToDateHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: { status: 'up-to-date', currentVersion: '0.3.0', platformKey: 'mac-arm64-zip', canAutoInstall: true },
    }),
  );
  assert.match(upToDateHtml, /latest version/i);

  const errorHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'error',
        currentVersion: '0.1.0',
        platformKey: 'mac-arm64-zip',
        canAutoInstall: true,
        errorMessage: 'timeout',
      },
    }),
  );
  assert.match(errorHtml, /timeout/);
  assert.match(errorHtml, /text-destructive/);
});

test('Desktop & Mobile About pages render clickable Official Website and GitHub links', () => {
  setLocale('zh-CN');
  const opened = [];
  const baseActions = {
    onSectionChange: () => {},
    onClose: () => {},
    onLocaleChange: () => {},
    onAppearanceChange: () => {},
    onFontPreferencesChange: () => {},
    onActivityIndicatorChange: () => {},
    onPresenceLayoutChange: () => {},
    onSearchChange: () => {},
    onSaveGateway: async () => ({ ok: true, message: 'ok' }),
    onTestGateway: async () => ({ ok: true, message: 'ok' }),
    onCopy: async () => true,
    onOpenExternalUrl: (url) => {
      opened.push(url);
    },
  };

  const baseSnapshot = {
    isOpen: true,
    section: 'about',
    locale: 'zh',
    appearance: 'obsidian-gold',
    fontPreferences: { family: 'system', sizeScale: 'medium', readingWidth: 'normal' },
    activityIndicator: 'surf-ribbon',
    presenceLayout: 'stage',
    platform: 'windows',
    appVersion: '0.1.0',
    searchQuery: '',
    gateway: { url: '', username: '', hasStoredPassword: false, status: 'disconnected' },
    providerViews: { status: 'idle' },
    gateways: [],
  };

  const desktopDriver = createReactHookDriver();
  const modalTree = desktopDriver.mount(() =>
    React.createElement(SettingsModal, { snapshot: baseSnapshot, actions: baseActions }),
  );
  const aboutLinks = findElements(
    modalTree,
    (n) => n?.props?.['data-testid'] === 'settings-about-website' || n?.props?.['data-testid'] === 'settings-about-github',
  );
  assert.equal(aboutLinks.length, 2);
  let prevented = 0;
  for (const link of aboutLinks) {
    link.props.onClick({ preventDefault: () => { prevented += 1; } });
  }
  assert.equal(prevented, 2);
  assert.deepEqual(opened, [
    'https://www.hermesflux.com',
    'https://github.com/heyhongbro/hermes-flux',
  ]);

  // Also test when onOpenExternalUrl is omitted (browser default link fallback)
  const fallbackTree = desktopDriver.mount(() =>
    React.createElement(SettingsModal, {
      snapshot: baseSnapshot,
      actions: { ...baseActions, onOpenExternalUrl: undefined },
    }),
  );
  const fallbackLinks = findElements(
    fallbackTree,
    (n) => n?.props?.['data-testid'] === 'settings-about-website' || n?.props?.['data-testid'] === 'settings-about-github',
  );
  let fallbackPrevented = 0;
  for (const link of fallbackLinks) {
    link.props.onClick({ preventDefault: () => { fallbackPrevented += 1; } });
  }
  assert.equal(fallbackPrevented, 0);

  // MobileSettingsPage About subpage
  opened.length = 0;
  const mobileDriver = createReactHookDriver();
  const mobileTree = mobileDriver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'about',
      appearancePref: 'dark',
      snapshot: baseSnapshot,
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      settingsActions: baseActions,
    }),
  );
  const mobileButtons = findElements(
    mobileTree,
    (n) => n?.props?.['data-testid'] === 'mobile-about-website' || n?.props?.['data-testid'] === 'mobile-about-github',
  );
  assert.equal(mobileButtons.length, 2);
  for (const btn of mobileButtons) {
    btn.props.onClick();
  }
  assert.deepEqual(opened, [
    'https://www.hermesflux.com',
    'https://github.com/heyhongbro/hermes-flux',
  ]);
});
