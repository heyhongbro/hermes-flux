import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_NATIVE_STRINGS,
  getDesktopActiveLang,
  getDesktopNativeStrings,
  onDesktopActiveLangChange,
  resolveDesktopSystemLocales,
  setDesktopActiveLang,
} from '../../dist/main/systemLocale.mjs';

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function loadCjsWithElectronMock(cjsPath, mockElectron) {
  const prevLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    return prevLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(cjsPath)];
    return require(cjsPath);
  } finally {
    Module._load = prevLoad;
  }
}

test('resolveDesktopSystemLocales prioritizes explicit --lang= and --lang CLI arguments', () => {
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.', '--lang=ja-JP'],
      platform: 'win32',
      getPreferredSystemLanguages: () => ['zh-CN'],
      getLocale: () => 'zh-CN',
    }),
    { explicitArg: true, locales: ['ja-JP'] },
  );
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.', '--lang', 'fr-FR'],
      platform: 'darwin',
      getPreferredSystemLanguages: () => ['en-US'],
      getLocale: () => 'en-US',
    }),
    { explicitArg: true, locales: ['fr-FR'] },
  );
});

test('resolveDesktopSystemLocales collects Linux POSIX env exclusively when non-empty and falls back when empty', () => {
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.'],
      platform: 'linux',
      env: { LC_ALL: 'uk_UA.UTF-8', LANGUAGE: 'uk_UA:ru_RU:en', LANG: 'C.UTF-8' },
      getPreferredSystemLanguages: () => ['ru_RU', 'de-DE'],
      getLocale: () => 'de-DE',
    }),
    { explicitArg: false, locales: ['uk_UA.UTF-8', 'uk_UA', 'ru_RU', 'en'] },
  );
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.'],
      platform: 'linux',
      env: { LANG: 'th_TH.UTF-8' },
      getPreferredSystemLanguages: () => ['zh-CN'],
      getLocale: () => 'zh-CN',
    }),
    { explicitArg: false, locales: ['th_TH.UTF-8'] },
  );
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.'],
      platform: 'linux',
      env: { LANG: 'C.UTF-8' },
      getPreferredSystemLanguages: () => ['ja-JP', 'en-US'],
      getLocale: () => 'en-US',
    }),
    { explicitArg: false, locales: ['ja-JP', 'en-US'] },
  );
});

test('resolveDesktopSystemLocales handles missing Electron APIs, prefers getPreferredSystemLanguages exclusively, and falls back to getLocale', () => {
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.'],
      platform: 'win32',
      env: {},
      getPreferredSystemLanguages: () => { throw new Error('unavailable'); },
      getLocale: () => { throw new Error('not ready'); },
    }),
    { explicitArg: false, locales: [] },
  );
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.'],
      platform: 'darwin',
      env: {},
      getPreferredSystemLanguages: () => ['ko-KR', '  ', 'en-US'],
      getLocale: () => 'zh-CN',
    }),
    { explicitArg: false, locales: ['ko-KR', 'en-US'] },
  );
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.'],
      platform: 'win32',
      env: {},
      getPreferredSystemLanguages: () => ['th-TH'],
      getLocale: () => 'zh-CN',
    }),
    { explicitArg: false, locales: ['th-TH'] },
  );
  assert.deepEqual(
    resolveDesktopSystemLocales({
      argv: ['electron', '.'],
      platform: 'win32',
      env: {},
      getPreferredSystemLanguages: () => [],
      getLocale: () => 'fr-FR',
    }),
    { explicitArg: false, locales: ['fr-FR'] },
  );
});

test('preload getSystemLocaleInfo handles valid, malformed, and throwing sendSync responses', () => {
  const loadPreload = (sendSync) => {
    let exposedBridge = null;
    loadCjsWithElectronMock(path.join(desktopDir, 'dist/preload/index.js'), {
      contextBridge: { exposeInMainWorld: (_name, api) => { exposedBridge = api; } },
      ipcRenderer: {
        invoke: async () => undefined,
        send: () => {},
        sendSync,
        on: () => {},
        removeListener: () => {},
      },
    });
    return exposedBridge;
  };

  const explicitBridge = loadPreload(() => ({ explicitArg: true, locales: ['ja-JP'] }));
  assert.deepEqual(explicitBridge.getSystemLocaleInfo(), { explicitArg: true, locales: ['ja-JP'] });

  const malformedBridge = loadPreload(() => ({}));
  assert.deepEqual(malformedBridge.getSystemLocaleInfo(), { explicitArg: false, locales: [] });

  const throwingBridge = loadPreload(() => { throw new Error('ipc unavailable'); });
  assert.deepEqual(throwingBridge.getSystemLocaleInfo(), { explicitArg: false, locales: [] });
});

test('ipc system:get-locales-sync and system:get-info expose native preferred locales', () => {
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-sys-locale-'));
  try {
    const handlers = new Map();
    const listeners = new Map();
    const ipcMod = loadCjsWithElectronMock(path.join(desktopDir, 'dist/main/ipc.cjs'), {
      ipcMain: {
        handle: (ch, fn) => handlers.set(ch, fn),
        removeHandler: (ch) => handlers.delete(ch),
        on: (ch, fn) => listeners.set(ch, fn),
      },
      BrowserWindow: class {},
      shell: {},
      dialog: {},
      app: {
        getPath: () => tempUserData,
        getAppPath: () => tempUserData,
        getVersion: () => '0.1.4',
        isPackaged: false,
        getPreferredSystemLanguages: () => ['fr-FR', 'en-US'],
        getLocale: () => 'en-US',
      },
      clipboard: {},
      protocol: { handle: () => {} },
      safeStorage: { isEncryptionAvailable: () => false },
      net: {},
    });
    const mockWin = {
      isDestroyed: () => false,
      webContents: { send: () => {}, on: () => {} },
    };
    ipcMod.registerIpcHandlers(mockWin);

    const syncEvent = {};
    listeners.get('system:get-locales-sync')(syncEvent);
    assert.ok(Array.isArray(syncEvent.returnValue.locales));
    assert.ok(syncEvent.returnValue.locales.includes('fr-FR'));

    const info = handlers.get('system:get-info')();
    assert.ok(Array.isArray(info.systemLocales));
    assert.ok(info.systemLocales.includes('fr-FR'));

    assert.doesNotThrow(() => {
      listeners.get('system:set-locale')({}, 'ja');
      listeners.get('system:set-locale')({}, 123);
    });

    const changes = [];
    const off = onDesktopActiveLangChange((lang) => changes.push(lang));
    setDesktopActiveLang('ja');
    setDesktopActiveLang('unsupported-xyz');
    setDesktopActiveLang('ja');
    assert.deepEqual(changes, ['ja']);
    assert.equal(getDesktopActiveLang(), 'ja');
    assert.equal(getDesktopNativeStrings().quit, DESKTOP_NATIVE_STRINGS.ja.quit);
    off();
    setDesktopActiveLang('en');
    assert.deepEqual(changes, ['ja']);
    assert.equal(Object.keys(DESKTOP_NATIVE_STRINGS).length, 17);
    for (const [lang, strs] of Object.entries(DESKTOP_NATIVE_STRINGS)) {
      for (const [k, v] of Object.entries(strs)) {
        assert.ok(typeof v === 'string' && v.trim().length > 0, `${lang}.${k} empty`);
      }
    }
  } finally {
    fs.rmSync(tempUserData, { recursive: true, force: true });
  }
});

test('preload setSystemLocale forwards to IPC and ignores errors safely', () => {
  const sent = [];
  let exposedBridge = null;
  loadCjsWithElectronMock(path.join(desktopDir, 'dist/preload/index.js'), {
    contextBridge: { exposeInMainWorld: (_name, api) => { exposedBridge = api; } },
    ipcRenderer: {
      invoke: async () => undefined,
      send: (ch, val) => sent.push([ch, val]),
      sendSync: () => ({ explicitArg: false, locales: [] }),
      on: () => {},
      removeListener: () => {},
    },
  });
  exposedBridge.setSystemLocale('ar');
  assert.deepEqual(sent, [['system:set-locale', 'ar']]);

  let throwingBridge = null;
  loadCjsWithElectronMock(path.join(desktopDir, 'dist/preload/index.js'), {
    contextBridge: { exposeInMainWorld: (_name, api) => { throwingBridge = api; } },
    ipcRenderer: {
      invoke: async () => undefined,
      send: () => { throw new Error('closed'); },
      sendSync: () => ({ explicitArg: false, locales: [] }),
      on: () => {},
      removeListener: () => {},
    },
  });
  assert.doesNotThrow(() => throwingBridge.setSystemLocale('fr'));
});

test('tray.cjs builds localized menu items and cleans up on destroy', () => {
  const builtMenus = [];
  let destroyed = false;
  let shown = 0;
  let focused = 0;
  let quitCalls = 0;
  const { HermesFluxTray } = loadCjsWithElectronMock(path.join(desktopDir, 'dist/main/tray.cjs'), {
    Tray: class {
      setToolTip() {}
      setContextMenu(m) { builtMenus.push(m); }
      on() {}
      destroy() { destroyed = true; }
    },
    Menu: { buildFromTemplate: (tpl) => tpl },
    app: { quit: () => { quitCalls += 1; } },
    BrowserWindow: class {},
    nativeImage: {
      createFromPath: () => ({ resize: () => ({}) }),
      createFromBuffer: () => ({}),
    },
  });
  const tray = new HermesFluxTray({ show: () => { shown += 1; }, focus: () => { focused += 1; } });
  tray.init();
  assert.equal(builtMenus.length, 1);
  assert.equal(builtMenus[0].length, 3);
  assert.ok(builtMenus[0][0].label.length > 0 && builtMenus[0][2].label.length > 0);
  builtMenus[0][0].click();
  builtMenus[0][2].click();
  assert.equal(shown, 1);
  assert.equal(focused, 1);
  assert.equal(quitCalls, 1);
  tray.destroy();
  assert.equal(destroyed, true);
});

test('window.cjs context-menu populates localized labels for selection and editable inputs', () => {
  const wcHandlers = new Map();
  const appended = [];
  let popups = 0;
  const { createMainWindow } = loadCjsWithElectronMock(path.join(desktopDir, 'dist/main/window.cjs'), {
    BrowserWindow: class {
      constructor() {
        this.webContents = { on: (ev, fn) => wcHandlers.set(ev, fn), send: () => {} };
      }
      on() {}
      isDestroyed() { return false; }
      isMaximized() { return false; }
      setBackgroundMaterial() {}
      once() {}
      show() {}
      setMenuBarVisibility() {}
      removeMenu() {}
    },
    Menu: class {
      append(item) { appended.push(item); }
      popup() { popups += 1; }
    },
    MenuItem: class {
      constructor(opts) { Object.assign(this, opts); }
    },
    app: { getPath: () => '', isPackaged: false },
  });
  createMainWindow();
  const contextMenu = wcHandlers.get('context-menu');
  assert.equal(typeof contextMenu, 'function');

  contextMenu({}, { selectionText: 'hello', isEditable: false });
  assert.equal(popups, 1);
  assert.ok(appended.some((i) => i.role === 'copy' && i.label.length > 0));
  assert.ok(appended.some((i) => i.role === 'selectAll' && i.label.length > 0));

  appended.length = 0;
  contextMenu({}, { selectionText: '', isEditable: true });
  assert.equal(popups, 2);
  assert.deepEqual(
    appended.filter((i) => i.role).map((i) => i.role),
    ['cut', 'copy', 'paste', 'selectAll'],
  );
});
