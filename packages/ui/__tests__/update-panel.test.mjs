import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UpdatePanel, MobileHomeScreen, buildMobileHomeModel, setLocale } from '../dist/index.js';
import { SettingsModal } from '../dist/components-react/settings/SettingsModal.js';
import { hasPendingAppUpdate } from '../dist/components-react/settings/settingsModel.js';
import { MobileMenuRow } from '../dist/components-react/mobile/MobileMenuPrimitives.js';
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
  assert.match(downloadedHtml, /<svg/);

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

  const notesHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'available',
        currentVersion: '0.1.0',
        platformKey: 'android-apk',
        canAutoInstall: true,
        latestVersion: '0.2.0',
        combinedNotesMarkdown: '### v0.2.0\n- **Fixed** version mismatch\n- Added `DownloadManager`',
      },
    }),
  );
  assert.match(notesHtml, /settings-update-notes/);
  assert.match(notesHtml, /conv-markdown/);
  assert.match(notesHtml, /<strong>Fixed<\/strong>/);
  assert.doesNotMatch(notesHtml, /<pre[^>]*data-testid="settings-update-notes"/);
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
  const [details] = findElements(modalTree, n =>
    Array.isArray(n.props?.children) && n.props.children[0]?.props?.['data-settings-anchor'] === 'about-platform',
  );
  assert.ok(details);
  assert.match(details.props.className, /\bflex-col\b/);
  assert.deepEqual(details.props.children.map(({ props }) => props['data-settings-anchor'] ?? props['data-testid']),
    ['about-platform', 'about-protocol', 'settings-about-website', 'settings-about-github']);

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
  assert.deepEqual(fallbackLinks.map(link => link.props.href), opened);
  let fallbackPrevented = 0;
  for (const link of fallbackLinks) {
    assert.equal(link.props.target, '_blank');
    assert.equal(link.props.rel, 'noopener noreferrer');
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
  assert.equal(mobileTree?.props?.['data-flux-island'], '', 'MobileSettingsPage root must declare data-flux-island="" so base button reset applies');
  const mobileButtons = findElements(
    mobileTree,
    (n) => n?.props?.['data-testid'] === 'mobile-about-website' || n?.props?.['data-testid'] === 'mobile-about-github',
  );
  assert.equal(mobileButtons.length, 2);
  for (const btn of mobileButtons) {
    const classes = typeof btn.props.className === 'string' ? btn.props.className.split(/\s+/) : [];
    for (const token of ['bg-transparent', 'min-h-11']) {
      assert.ok(
        classes.includes(token),
        `About external link button ${btn.props['data-testid']} must include ${token} for borderless mobile row`,
      );
    }
    assert.equal(
      classes.includes('border-0'),
      false,
      `About external link button ${btn.props['data-testid']} must not include border-0 inside divide-y (overrides bottom hairline)`,
    );
    btn.props.onClick();
  }
  assert.deepEqual(opened, [
    'https://www.hermesflux.com',
    'https://github.com/heyhongbro/hermes-flux',
  ]);

  // Verify @layer base [data-flux-island] button reset strips native button border and background
  const tailwindCss = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'tailwind-entry.css'), 'utf8');
  const baseResetMatch = tailwindCss.match(/@layer\s+base\s*\{[\s\S]*?\[data-flux-island\]\s+button[\s\S]*?\{([^}]*)\}/);
  assert.ok(baseResetMatch, 'tailwind-entry.css must declare @layer base [data-flux-island] button reset');
  assert.match(baseResetMatch[1], /background:\s*transparent/);
  assert.match(baseResetMatch[1], /border:\s*0/);
});

test('hasPendingAppUpdate classifies actionable update statuses across all states', () => {
  assert.equal(hasPendingAppUpdate(undefined), false);
  for (const status of ['idle', 'checking', 'up-to-date', 'error']) {
    assert.equal(hasPendingAppUpdate({ status, currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false }), false);
  }
  for (const status of ['available', 'downloading', 'downloaded']) {
    assert.equal(hasPendingAppUpdate({ status, currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false }), true);
  }
});

test('MobileHomeScreen renders settings gear blue dot and aria-label when an update is pending', () => {
  setLocale('zh-CN');
  try {
    const model = buildMobileHomeModel({
      activeSessionId: 'sess-1',
      profiles: [{ name: 'default', displayName: '默认助手', isDefault: true }],
      groups: [],
      sessions: [],
      profileName: 'default',
      searchQuery: '',
      gatewayCount: 1,
      showGatewayBadge: false,
      collapsed: { bots: false, groups: false, sessions: false },
      nowMs: 1_700_000_000_000,
    });

    const baseSnapshot = {
      isOpen: false,
      section: 'about',
      locale: 'zh',
      appearance: 'obsidian-gold',
      fontPreferences: { family: 'system', sizeScale: 'medium', readingWidth: 'normal' },
      activityIndicator: 'surf-ribbon',
      presenceLayout: 'dock',
      platform: 'android',
      appVersion: '0.1.2',
      searchQuery: '',
      gateway: { url: '', username: '', hasStoredPassword: false, status: 'connected' },
      providerViews: { status: 'idle' },
      gateways: [],
    };

    const makeProps = (appUpdate) => ({
      homeTab: 'chats',
      model,
      allProfiles: [{ name: 'default', displayName: '默认助手', isDefault: true }],
      groupAvatars: [],
      activeBotName: 'default',
      gatewayConnected: true,
      gatewayConnecting: false,
      searchOpen: false,
      settingsSnapshot: appUpdate === undefined ? baseSnapshot : { ...baseSnapshot, appUpdate },
      modelDetails: [],
      onSelectHomeTab: () => {},
      onSelectBotSubpage: () => {},
      onOpenSettings: () => {},
      onOpenSettingsGateway: () => {},
      onOpenSearch: () => {},
      onCloseSearch: () => {},
      onSearchChange: () => {},
      onOpenNewChat: () => {},
      onToggleSection: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenActionSheet: () => {},
      settingsActions: {},
    });

    for (const appUpdate of [
      undefined,
      { status: 'idle', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false },
      { status: 'checking', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false },
      { status: 'up-to-date', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false },
      { status: 'error', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false, errorMessage: 'net' },
    ]) {
      const html = renderToStaticMarkup(React.createElement(MobileHomeScreen, makeProps(appUpdate)));
      assert.doesNotMatch(html, /mobile-settings-update-dot/);
      assert.match(html, /aria-label="打开设置"/);
    }

    for (const status of ['available', 'downloading', 'downloaded']) {
      const html = renderToStaticMarkup(
        React.createElement(
          MobileHomeScreen,
          makeProps({ status, currentVersion: '0.1.2', latestVersion: '0.1.3', downloadPercent: 50, platformKey: 'android', canAutoInstall: false }),
        ),
      );
      assert.match(html, /data-testid="mobile-settings-update-dot"/);
      assert.match(html, /m-float-circle-btn__update-dot/);
      assert.match(html, /aria-label="设置（有新版本可用）"/);
    }

    setLocale('en-US');
    const enHtml = renderToStaticMarkup(
      React.createElement(
        MobileHomeScreen,
        makeProps({ status: 'available', currentVersion: '0.1.2', latestVersion: '0.1.3', platformKey: 'android', canAutoInstall: false }),
      ),
    );
    assert.match(enHtml, /aria-label="Settings \(update available\)"/);
  } finally {
    setLocale('zh-CN');
  }
});

test('MobileSettingsPage Option A About row shows blue update badge and hides static version summary', () => {
  setLocale('zh-CN');
  try {
    const baseSnapshot = {
      isOpen: true,
      section: 'about',
      locale: 'zh',
      appearance: 'obsidian-gold',
      fontPreferences: { family: 'system', sizeScale: 'medium', readingWidth: 'normal' },
      activityIndicator: 'surf-ribbon',
      presenceLayout: 'dock',
      platform: 'android',
      appVersion: '0.1.2',
      searchQuery: '',
      gateway: { url: '', username: '', hasStoredPassword: false, status: 'connected' },
      providerViews: { status: 'idle' },
      gateways: [],
    };

    const renderRoot = (appUpdate) =>
      renderToStaticMarkup(
        React.createElement(MobileSettingsPage, {
          open: true,
          subpage: null,
          appearancePref: 'dark',
          snapshot: appUpdate === undefined ? baseSnapshot : { ...baseSnapshot, appUpdate },
          onClose: () => {},
          onSelectSubpage: () => {},
          onSetAppearancePreference: () => {},
          settingsActions: {},
        }),
      );

    // Inactive states: no badge, static v0.1.2 summary shown
    for (const appUpdate of [
      undefined,
      { status: 'idle', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false },
      { status: 'checking', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false },
      { status: 'up-to-date', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false },
      { status: 'error', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false, errorMessage: 'boom' },
    ]) {
      const html = renderRoot(appUpdate);
      assert.doesNotMatch(html, /mobile-settings-about-update-badge/);
      assert.match(html, />v0\.1\.2</);
    }

    // available with version -> zh
    const availHtml = renderRoot({ status: 'available', currentVersion: '0.1.2', latestVersion: '0.1.3', platformKey: 'android', canAutoInstall: false });
    assert.match(availHtml, /data-testid="mobile-settings-about-update-badge"/);
    assert.match(availHtml, /m-menu-row__badge--info/);
    assert.match(availHtml, /m-menu-row__badge-dot/);
    assert.match(availHtml, /新版本 v0\.1\.3/);
    assert.doesNotMatch(availHtml, />v0\.1\.2</);

    // available without version -> zh fallback
    const availGenericHtml = renderRoot({ status: 'available', currentVersion: '0.1.2', latestVersion: '   ', platformKey: 'android', canAutoInstall: false });
    assert.match(availGenericHtml, /有新版本/);

    // downloading with and without downloadPercent -> zh
    const dlHtml = renderRoot({ status: 'downloading', currentVersion: '0.1.2', latestVersion: '0.1.3', downloadPercent: 64, platformKey: 'android', canAutoInstall: false });
    assert.match(dlHtml, /下载中 64%/);
    const dlZeroHtml = renderRoot({ status: 'downloading', currentVersion: '0.1.2', latestVersion: '0.1.3', platformKey: 'android', canAutoInstall: false });
    assert.match(dlZeroHtml, /下载中 0%/);

    // downloaded with and without version -> zh
    const readyHtml = renderRoot({ status: 'downloaded', currentVersion: '0.1.2', latestVersion: '0.1.3', platformKey: 'android', canAutoInstall: false });
    assert.match(readyHtml, /可更新 v0\.1\.3/);
    const readyGenericHtml = renderRoot({ status: 'downloaded', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false });
    assert.match(readyGenericHtml, /可更新/);

    // en locale coverage
    setLocale('en-US');
    assert.match(renderRoot({ status: 'available', currentVersion: '0.1.2', latestVersion: '0.1.3', platformKey: 'android', canAutoInstall: false }), /New v0\.1\.3/);
    assert.match(renderRoot({ status: 'available', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false }), /Update available/);
    assert.match(renderRoot({ status: 'downloading', currentVersion: '0.1.2', downloadPercent: 42, platformKey: 'android', canAutoInstall: false }), /Downloading 42%/);
    assert.match(renderRoot({ status: 'downloaded', currentVersion: '0.1.2', latestVersion: '0.1.3', platformKey: 'android', canAutoInstall: false }), /Update v0\.1\.3/);
    assert.match(renderRoot({ status: 'downloaded', currentVersion: '0.1.2', platformKey: 'android', canAutoInstall: false }), /Update ready/);
  } finally {
    setLocale('zh-CN');
  }
});

test('MobileMenuRow renders default badge without dot and info badge with dot and testId', () => {
  const defaultBadgeHtml = renderToStaticMarkup(
    React.createElement(MobileMenuRow, {
      icon: React.createElement('span', null, 'i'),
      title: 'Row',
      badge: '3',
      testId: 'row-default',
      onClick: () => {},
    }),
  );
  assert.match(defaultBadgeHtml, /class="m-menu-row__badge"/);
  assert.doesNotMatch(defaultBadgeHtml, /m-menu-row__badge--info/);
  assert.doesNotMatch(defaultBadgeHtml, /m-menu-row__badge-dot/);

  const infoBadgeHtml = renderToStaticMarkup(
    React.createElement(MobileMenuRow, {
      icon: React.createElement('span', null, 'i'),
      title: 'Row',
      badge: 'New v0.1.3',
      badgeTone: 'info',
      badgeDot: true,
      badgeTestId: 'about-update-pill',
      testId: 'row-info',
      onClick: () => {},
    }),
  );
  assert.match(infoBadgeHtml, /class="m-menu-row__badge m-menu-row__badge--info"/);
  assert.match(infoBadgeHtml, /data-testid="about-update-pill"/);
  assert.match(infoBadgeHtml, /m-menu-row__badge-dot/);

  const noBadgeHtml = renderToStaticMarkup(
    React.createElement(MobileMenuRow, {
      icon: React.createElement('span', null, 'i'),
      title: 'Row',
      badge: undefined,
      testId: 'row-empty',
      onClick: () => {},
    }),
  );
  assert.doesNotMatch(noBadgeHtml, /m-menu-row__badge/);
});

test('MobileSettingsPage renders unknown version when appVersion is absent and omits empty v-prefix summary', () => {
  setLocale('zh-CN');
  try {
    const baseSnapshot = {
      isOpen: true,
      section: 'about',
      locale: 'zh',
      appearance: 'obsidian-gold',
      fontPreferences: { family: 'system', sizeScale: 'medium', readingWidth: 'normal' },
      activityIndicator: 'surf-ribbon',
      presenceLayout: 'stage',
      platform: 'android',
      appVersion: '',
      searchQuery: '',
      gateway: { url: '', username: '', hasStoredPassword: false, status: 'disconnected' },
      providerViews: { status: 'idle' },
      gateways: [],
      projects: [],
      skills: [],
      mcpServers: [],
      bots: [],
      busy: {},
    };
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
    };

    const rootMissingHtml = renderToStaticMarkup(
      React.createElement(MobileSettingsPage, {
        snapshot: baseSnapshot,
        actions: baseActions,
        settingsActions: baseActions,
        subpage: 'root',
        onSelectSubpage: () => {},
        onBack: () => {},
      }),
    );
    assert.doesNotMatch(rootMissingHtml, /v0\.1\.0/);
    assert.doesNotMatch(rootMissingHtml, /m-menu-row__summary">v</);

    const aboutMissingHtml = renderToStaticMarkup(
      React.createElement(MobileSettingsPage, {
        snapshot: baseSnapshot,
        actions: baseActions,
        settingsActions: baseActions,
        subpage: 'about',
        onSelectSubpage: () => {},
        onBack: () => {},
      }),
    );
    assert.match(aboutMissingHtml, /未知/);
    assert.doesNotMatch(aboutMissingHtml, /0\.1\.0/);

    const rootPresentHtml = renderToStaticMarkup(
      React.createElement(MobileSettingsPage, {
        snapshot: { ...baseSnapshot, appVersion: '0.1.3' },
        actions: baseActions,
        settingsActions: baseActions,
        subpage: 'root',
        onSelectSubpage: () => {},
        onBack: () => {},
      }),
    );
    assert.match(rootPresentHtml, />v0\.1\.3</);

    const aboutPresentHtml = renderToStaticMarkup(
      React.createElement(MobileSettingsPage, {
        snapshot: { ...baseSnapshot, appVersion: '0.1.3' },
        actions: baseActions,
        settingsActions: baseActions,
        subpage: 'about',
        onSelectSubpage: () => {},
        onBack: () => {},
      }),
    );
    assert.match(aboutPresentHtml, />0\.1\.3</);
  } finally {
    setLocale('zh-CN');
  }
});
