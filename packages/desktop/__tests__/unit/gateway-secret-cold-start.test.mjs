/**
 * 单网关凭据冷启动闭环行为测试（模拟杀进程重启，不 mock 内部密钥键名）
 * (packages/desktop/__tests__/unit/gateway-secret-cold-start.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCapacitorPlatformBridge } from '../../../mobile/dist/capacitor-bridge.mjs';
import { createAppBootstrap } from '../../dist/renderer/bootstrap/appBootstrap.mjs';
import { createOnboardingController } from '../../dist/renderer/events/onboardingController.mjs';
import { gcOrphanGatewayCredentials } from '../../dist/renderer/gateway/gatewayPurgeService.mjs';
import {
  clearRuntimeGatewaySecrets,
  GATEWAY_REGISTRY_STORAGE_KEY,
  hydrateSingleGatewaySecret,
  loadGatewayConfigs,
  saveGatewayConfigs,
  saveSingleGatewaySecret,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';

async function flushAsync() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function createPersistentLocalStorage(map = new Map()) {
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
    map,
  };
}

function createPersistentFilesystem(fileStore = new Map()) {
  return {
    readFile: async ({ path }) => {
      const content = fileStore.get(path);
      if (typeof content !== 'string') {
        throw new Error('File not found');
      }
      return { data: content };
    },
    writeFile: async ({ path, data }) => {
      fileStore.set(path, String(data));
      return { uri: `file://${path}` };
    },
  };
}

function createBootstrapHarness({ state, bridge, onConnect }) {
  return createAppBootstrap({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => bridge,
    getGatewayClient: () => null,
    connect: () => {
      onConnect?.(state.password);
    },
    restoreCacheToState: async () => {},
    refreshProfilesFromServer: async () => {},
    syncSystemWindow: async () => {},
    fontPreferences: { family: 'sans-serif', size: 14 },
    logBoot: () => {},
  });
}

function withGlobalOverrides(fn) {
  const hadDoc = 'document' in globalThis;
  const savedDoc = globalThis.document;
  const hadStorage = 'localStorage' in globalThis;
  const savedStorage = globalThis.localStorage;
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      clearRuntimeGatewaySecrets();
      if (hadDoc) globalThis.document = savedDoc;
      else delete globalThis.document;
      if (hadStorage) globalThis.localStorage = savedStorage;
      else delete globalThis.localStorage;
    });
}

test('Android/Mobile 冷启动闭环: onConnectGateway 落盘后模拟杀进程重启，appBootstrap.init() 应恢复网关密码并用于 connect()', async () => {
  await withGlobalOverrides(async () => {
    delete globalThis.document;
    clearRuntimeGatewaySecrets();

    const fileStore = new Map();
    const filesystem = createPersistentFilesystem(fileStore);
    const lsMap = new Map();
    globalThis.localStorage = createPersistentLocalStorage(lsMap);

    const bridge1 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
    const draftState = {
      gatewayUrl: '',
      username: '',
      password: '',
      profileName: 'default',
      settingsGatewayId: '',
      settingsProfiles: { status: 'idle' },
    };
    createSettingsGatewayController({
      getState: () => draftState,
      getGatewayConfigs: () => loadGatewayConfigs(),
      saveGatewayConfigs: (next) => saveGatewayConfigs(next),
      getDesktopApi: () => bridge1,
      testConnection: async () => ({ ok: true }),
      connect: async () => {},
      disconnect: () => {},
      render: () => {},
      t: (k) => k,
      bootLog: { warn: () => {} },
      showToast: () => {},
      runBusy: async (task) => { await task(); },
    }).actions.onConnectGateway({
      url: 'http://127.0.0.1:9119',
      username: 'alice',
      password: 'secret-pw',
      profileName: 'default',
    });
    await flushAsync();

    assert.equal(lsMap.has('hermes_flux_password'), false);
    assert.ok(fileStore.has('gateway-secrets.json'));

    clearRuntimeGatewaySecrets();
    const bridge2 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
    const bootState = {
      theme: 'obsidian-gold',
      lang: 'zh',
      platform: 'android',
      gatewayConnected: false,
      gatewayConnecting: false,
      gatewayUrl: loadGatewayConfigs()[0]?.url ?? '',
      username: loadGatewayConfigs()[0]?.username ?? '',
      password: '',
      profileName: 'default',
      messages: [],
      availableModels: [],
      modelCatalog: [],
    };

    let passwordSeenInConnect = null;
    await createBootstrapHarness({
      state: bootState,
      bridge: bridge2,
      onConnect: (pw) => {
        passwordSeenInConnect = pw;
      },
    }).init();

    assert.equal(bootState.password, 'secret-pw');
    assert.equal(passwordSeenInConnect, 'secret-pw');
  });
});

test('onAddGateway 添加非 default id 的单网关后冷启动，appBootstrap.init() 按 origin + credentialRef 恢复密码', async () => {
  await withGlobalOverrides(async () => {
    delete globalThis.document;
    clearRuntimeGatewaySecrets();

    const fileStore = new Map();
    const filesystem = createPersistentFilesystem(fileStore);
    const lsMap = new Map();
    const storage = createPersistentLocalStorage(lsMap);
    globalThis.localStorage = storage;

    const bridge1 = createCapacitorPlatformBridge({ platform: 'ios', filesystem });
    const state1 = {
      gatewayUrl: '',
      username: '',
      password: '',
      profileName: 'default',
      settingsGatewayId: '',
      gatewayConnected: false,
      gatewayConnecting: false,
      gatewayLatencyMs: 0,
    };
    const controller = createSettingsGatewayController({
      getState: () => state1,
      getGatewayConfigs: () => loadGatewayConfigs(storage),
      saveGatewayConfigs: (cfgs) => saveGatewayConfigs(cfgs, storage),
      getDesktopApi: () => bridge1,
      testConnection: async () => ({ ok: true, latency: 5 }),
      connect: async () => {},
      disconnect: () => {},
      render: () => {},
      t: (k) => k,
      bootLog: { warn: () => {} },
      showToast: () => {},
      runBusy: async (task) => task(),
    });

    const addRes = await controller.actions.onAddGateway({
      name: 'Office',
      url: 'https://gw.example.com:9119',
      username: 'bob',
      password: 'ios-single-pw',
      profileName: 'work',
    });
    assert.equal(addRes.ok, true);
    assert.ok(addRes.gatewayId && addRes.gatewayId !== 'default');

    clearRuntimeGatewaySecrets();
    const bridge2 = createCapacitorPlatformBridge({ platform: 'ios', filesystem });
    const savedCfg = loadGatewayConfigs(storage)[0];
    const bootState = {
      theme: 'obsidian-gold',
      lang: 'zh',
      platform: 'ios',
      gatewayConnected: false,
      gatewayConnecting: false,
      gatewayUrl: savedCfg?.url ?? '',
      username: savedCfg?.username ?? '',
      password: '',
      profileName: 'work',
      messages: [],
      availableModels: [],
      modelCatalog: [],
    };
    await createBootstrapHarness({ state: bootState, bridge: bridge2 }).init();
    assert.equal(bootState.password, 'ios-single-pw');
  });
});

test('旧版升级与密码轮换: 兼容读取历史 gw:<origin>，改密后优先读取新 cred1_* 而非残留旧键', async () => {
  await withGlobalOverrides(async () => {
    delete globalThis.document;
    clearRuntimeGatewaySecrets();

    const fileStore = new Map([
      ['gateway-secrets.json', JSON.stringify({ 'gw:http://127.0.0.1:9119': 'old-legacy-pw' })],
    ]);
    const filesystem = createPersistentFilesystem(fileStore);
    const lsMap = new Map([
      ['hermes_flux_gateway_url', 'http://127.0.0.1:9119'],
      ['hermes_flux_username', 'alice'],
    ]);
    globalThis.localStorage = createPersistentLocalStorage(lsMap);

    // 第一次冷启动：无 gateways_v1，回退读取旧 gw:<origin>
    const bridge1 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
    const boot1 = {
      theme: 'obsidian-gold',
      lang: 'zh',
      platform: 'android',
      gatewayConnected: false,
      gatewayConnecting: false,
      gatewayUrl: 'http://127.0.0.1:9119',
      username: 'alice',
      password: '',
      profileName: 'default',
      messages: [],
      availableModels: [],
      modelCatalog: [],
    };
    await createBootstrapHarness({ state: boot1, bridge: bridge1 }).init();
    assert.equal(boot1.password, 'old-legacy-pw');

    // 用户修改密码：写入 cred1_*，磁盘仍残留旧 gw:<origin>
    const rotState = {
      gatewayUrl: 'http://127.0.0.1:9119',
      username: 'alice',
      password: '',
      profileName: 'default',
      settingsGatewayId: '',
      settingsProfiles: { status: 'idle' },
    };
    createSettingsGatewayController({
      getState: () => rotState,
      getGatewayConfigs: () => loadGatewayConfigs(),
      saveGatewayConfigs: (next) => saveGatewayConfigs(next),
      getDesktopApi: () => bridge1,
      testConnection: async () => ({ ok: true }),
      connect: async () => {},
      disconnect: () => {},
      render: () => {},
      t: (k) => k,
      bootLog: { warn: () => {} },
      showToast: () => {},
      runBusy: async (task) => { await task(); },
    }).actions.onConnectGateway({
      url: 'http://127.0.0.1:9119',
      username: 'alice',
      password: 'new-rotated-pw',
      profileName: 'default',
    });
    await flushAsync();

    // 第二次冷启动：必须读出新密码，不能被旧键覆盖
    clearRuntimeGatewaySecrets();
    const bridge2 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
    const boot2 = {
      ...boot1,
      password: '',
    };
    await createBootstrapHarness({ state: boot2, bridge: bridge2 }).init();
    assert.equal(boot2.password, 'new-rotated-pw');
  });
});

test('hydrateSingleGatewaySecret 迁移遗留 localStorage 明文密码（成功清除明文、失败保留明文）', async () => {
  clearRuntimeGatewaySecrets();
  const fileStore = new Map();
  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    filesystem: createPersistentFilesystem(fileStore),
  });
  const lsMap = new Map([['hermes_flux_password', 'plain-legacy-pw']]);
  const storage = createPersistentLocalStorage(lsMap);

  const hydrated = await hydrateSingleGatewaySecret({
    gatewayUrl: 'http://127.0.0.1:9119',
    username: 'alice',
    storage,
    secretBridge: bridge,
  });
  assert.equal(hydrated, 'plain-legacy-pw');
  assert.equal(lsMap.has('hermes_flux_password'), false);
  assert.ok(loadGatewayConfigs(storage)[0]?.credentialRef?.startsWith('cred1_'));

  // 重启后不带明文可再次水合
  clearRuntimeGatewaySecrets();
  const rebootBridge = createCapacitorPlatformBridge({
    platform: 'android',
    filesystem: createPersistentFilesystem(fileStore),
  });
  const afterReboot = await hydrateSingleGatewaySecret({
    gatewayUrl: 'http://127.0.0.1:9119',
    username: 'alice',
    storage,
    secretBridge: rebootBridge,
  });
  assert.equal(afterReboot, 'plain-legacy-pw');

  // 写入返回 false 时严禁提前删除遗留明文
  const lsFailMap = new Map([['hermes_flux_password', 'keep-me']]);
  const failStorage = createPersistentLocalStorage(lsFailMap);
  const failed = await hydrateSingleGatewaySecret({
    gatewayUrl: 'http://127.0.0.1:9119',
    storage: failStorage,
    secretBridge: { setGatewaySecret: async () => false },
  });
  assert.equal(failed, 'keep-me');
  assert.equal(lsFailMap.get('hermes_flux_password'), 'keep-me');
});

test('首次保存无预存配置时落盘 credentialRef 免遭孤儿 GC 清理，且改 URL / 清空密码同步更新注册表', async () => {
  clearRuntimeGatewaySecrets();
  const fileStore = new Map();
  const filesystem = createPersistentFilesystem(fileStore);
  const bridge1 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
  const lsMap = new Map();
  const storage = createPersistentLocalStorage(lsMap);

  // 1. 空 localStorage 下直接 saveSingleGatewaySecret
  const saved1 = await saveSingleGatewaySecret({
    gatewayUrl: 'http://10.0.0.2:9119',
    password: 'pw-1',
    username: 'u1',
    secretBridge: bridge1,
    storage,
  });
  assert.equal(saved1.ok, true);
  assert.ok(saved1.credentialRef?.startsWith('cred1_'));
  const configsAfterSave = loadGatewayConfigs(storage);
  assert.equal(configsAfterSave.length, 1);
  assert.equal(configsAfterSave[0].credentialRef, saved1.credentialRef);

  // 2. 启动期孤儿 GC 不得误删刚保存的凭据
  const gcRes = await gcOrphanGatewayCredentials(configsAfterSave, bridge1);
  assert.deepEqual(gcRes.deleted, []);

  // 3. 同一 gatewayId 修改 URL 后，url 与 binding.origin 同步更新并可冷启动恢复
  const saved2 = await saveSingleGatewaySecret({
    gatewayUrl: 'https://gw.new-host.example:9443',
    password: 'pw-2',
    username: 'u1',
    gatewayId: configsAfterSave[0].id,
    secretBridge: bridge1,
    storage,
  });
  assert.equal(saved2.ok, true);
  assert.equal(loadGatewayConfigs(storage)[0].url, 'https://gw.new-host.example:9443');

  clearRuntimeGatewaySecrets();
  const bridge2 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
  const restoredNewUrl = await hydrateSingleGatewaySecret({
    gatewayUrl: 'https://gw.new-host.example:9443',
    username: 'u1',
    storage,
    secretBridge: bridge2,
  });
  assert.equal(restoredNewUrl, 'pw-2');

  // 4. 传空密码清空凭据时同步剥离注册表上的 credentialRef
  const cleared = await saveSingleGatewaySecret({
    gatewayUrl: 'https://gw.new-host.example:9443',
    password: '',
    gatewayId: configsAfterSave[0].id,
    secretBridge: bridge2,
    storage,
  });
  assert.equal(cleared.ok, true);
  assert.equal(loadGatewayConfigs(storage)[0].credentialRef, undefined);
});

test('onboardingController 点击 btn-save-and-connect 直接持久化 URL 与凭据并支持冷启动恢复', async () => {
  await withGlobalOverrides(async () => {
    clearRuntimeGatewaySecrets();
    const fileStore = new Map();
    const filesystem = createPersistentFilesystem(fileStore);
    const lsMap = new Map();
    globalThis.localStorage = createPersistentLocalStorage(lsMap);

    const elements = new Map([
      ['onboarding-gateway-url', { value: 'http://192.168.1.50:9119' }],
      ['onboarding-username', { value: 'ob-user' }],
      ['onboarding-password', { value: 'ob-pass' }],
      ['onboarding-profile-name', { value: 'ob-profile' }],
      ['btn-save-and-connect', {}],
    ]);
    const doc = { getElementById: (id) => elements.get(id) ?? null };
    globalThis.document = doc;

    const bridge1 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
    const obState = {
      gatewayUrl: '',
      username: '',
      password: '',
      profileName: 'default',
      testStatus: undefined,
    };
    let connectCalled = 0;
    const ctrl = createOnboardingController({
      getState: () => obState,
      render: () => {},
      connect: () => {
        connectCalled += 1;
      },
      testConnection: async () => ({ ok: true, latency: 10 }),
      switchApproval: async () => {},
      getDesktopApi: () => bridge1,
      t: (k) => k,
    });
    ctrl.bindDomEvents(doc);
    await elements.get('btn-save-and-connect').onclick();
    await flushAsync();

    assert.equal(connectCalled, 1);
    assert.equal(lsMap.get('hermes_flux_gateway_url'), 'http://192.168.1.50:9119');
    assert.equal(lsMap.get('hermes_flux_username'), 'ob-user');
    assert.equal(lsMap.get('hermes_flux_profile'), 'ob-profile');

    delete globalThis.document;
    clearRuntimeGatewaySecrets();
    const bridge2 = createCapacitorPlatformBridge({ platform: 'android', filesystem });
    const bootState = {
      theme: 'obsidian-gold',
      lang: 'zh',
      platform: 'android',
      gatewayConnected: false,
      gatewayConnecting: false,
      gatewayUrl: lsMap.get('hermes_flux_gateway_url') ?? '',
      username: lsMap.get('hermes_flux_username') ?? '',
      password: '',
      profileName: lsMap.get('hermes_flux_profile') ?? 'default',
      messages: [],
      availableModels: [],
      modelCatalog: [],
    };
    await createBootstrapHarness({ state: bootState, bridge: bridge2 }).init();
    assert.equal(bootState.password, 'ob-pass');
  });
});

test('settingsGatewayActions 冷启动应根据 credentialRef 回显 hasStoredPassword，改源未填新密码时清除旧引用', async () => {
  const lsMap = new Map([
    [
      GATEWAY_REGISTRY_STORAGE_KEY,
      JSON.stringify([
        { id: 'default', name: 'Primary', url: 'http://a.local:9119', enabled: true, routeKind: 'direct', credentialRef: 'cred1_primary001' },
        { id: 'gw-2', name: 'Secondary', url: 'http://b.local:9119', enabled: true, routeKind: 'direct', credentialRef: 'cred1_second002' },
      ]),
    ],
  ]);
  const storage = createPersistentLocalStorage(lsMap);
  const state = {
    gatewayUrl: 'http://a.local:9119',
    username: '',
    password: '',
    profileName: 'default',
    settingsGatewayId: '',
    gatewayConnected: false,
    gatewayConnecting: false,
    gatewayLatencyMs: 0,
  };
  const controller = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => loadGatewayConfigs(storage),
    saveGatewayConfigs: (cfgs) => saveGatewayConfigs(cfgs, storage),
    getDesktopApi: () => undefined,
    testConnection: async () => ({ ok: true, latency: 1 }),
    connect: async () => {},
    disconnect: () => {},
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (task) => task(),
  });

  const initialItems = controller.getItems();
  assert.equal(initialItems[0].hasStoredPassword, true);
  assert.equal(initialItems[1].hasStoredPassword, true);

  // 修改第二台网关的 origin 且不提供新密码 -> 清除 credentialRef 并置 hasStoredPassword 为 false
  const updated = await controller.actions.onUpdateGateway('gw-2', {
    name: 'Secondary',
    url: 'http://b-changed.local:9119',
    username: '',
    password: '',
    profileName: 'default',
  });
  assert.equal(updated.ok, true);
  const afterItems = controller.getItems();
  assert.equal(afterItems[1].hasStoredPassword, false);
  assert.equal(loadGatewayConfigs(storage)[1].credentialRef, undefined);
});

test('hydrateSingleGatewaySecret 边界与降级分支: 空 URL、无 bridge、storage=null 及 getGatewaySecret 抛错安全降级', async () => {
  assert.equal(await hydrateSingleGatewaySecret({ gatewayUrl: '', initialPassword: 'init-empty' }), 'init-empty');
  assert.equal(await hydrateSingleGatewaySecret({ gatewayUrl: '   ', initialPassword: 'init' }), 'init');
  assert.equal(await hydrateSingleGatewaySecret({ gatewayUrl: 'http://127.0.0.1:9119', secretBridge: null }), '');
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://127.0.0.1:9119',
      username: 'plain-user',
      storage: null,
      secretBridge: {
        getGatewaySecret: async (k) => (k === 'gw:http://127.0.0.1:9119' ? 'no-storage-pw' : null),
      },
    }),
    'no-storage-pw',
  );
  // 非法 URL (targetOrigin 为空) 时仍可按 gatewayId 命中配置并走降级路径
  const invalidUrlStorage = createPersistentLocalStorage(
    new Map([
      [
        GATEWAY_REGISTRY_STORAGE_KEY,
        JSON.stringify([
          { id: 'gw-a', name: 'A', url: 'http://a.local:9119', enabled: true, routeKind: 'direct' },
          { id: 'gw-b', name: 'B', url: 'http://b.local:9119', enabled: true, routeKind: 'direct' },
        ]),
      ],
    ]),
  );
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'not-a-valid-url',
      gatewayId: 'gw-a',
      storage: invalidUrlStorage,
      secretBridge: {
        getGatewaySecret: async (k) => (k === 'gw-id:gw-a' ? 'pw-by-id' : null),
      },
    }),
    'pw-by-id',
  );
  // gatewayId 指向 gw-a，但 gatewayUrl 属于 gw-b 时按 origin 纠偏命中 gw-b
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://b.local:9119',
      gatewayId: 'gw-a',
      storage: invalidUrlStorage,
      secretBridge: {
        getGatewaySecret: async (k) => (k === 'gw-id:gw-b' ? 'pw-by-origin' : null),
      },
    }),
    'pw-by-origin',
  );
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://127.0.0.1:9119',
      initialPassword: 'keep-on-throw',
      secretBridge: {
        setGatewaySecret: async () => {
          throw new Error('vault write error');
        },
      },
    }),
    'keep-on-throw',
  );
  // secretBridge 属性访问抛错时触发外层 catch 安全回退
  const throwingGetterBridge = {
    get getGatewaySecret() {
      throw new Error('bridge getter broken');
    },
  };
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://127.0.0.1:9119',
      storage: null,
      secretBridge: throwingGetterBridge,
    }),
    '',
  );
});

test('Stryker 变异杀死: settingsGatewayActions.hasStoredPassword 区分首节点内存态与无凭据多节点', () => {
  const lsMap = new Map([
    [
      GATEWAY_REGISTRY_STORAGE_KEY,
      JSON.stringify([
        { id: 'gw-1', name: 'One', url: 'http://one.local:9119', enabled: true, routeKind: 'direct' },
        { id: 'gw-2', name: 'Two', url: 'http://two.local:9119', enabled: true, routeKind: 'direct' },
      ]),
    ],
  ]);
  const storage = createPersistentLocalStorage(lsMap);
  const state = {
    gatewayUrl: 'http://one.local:9119',
    username: '',
    password: '',
    profileName: 'default',
    settingsGatewayId: '',
    gatewayConnected: false,
    gatewayConnecting: false,
    gatewayLatencyMs: 0,
  };
  const controller = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => loadGatewayConfigs(storage),
    saveGatewayConfigs: (cfgs) => saveGatewayConfigs(cfgs, storage),
    getDesktopApi: () => undefined,
    testConnection: async () => ({ ok: true, latency: 1 }),
    connect: async () => {},
    disconnect: () => {},
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (task) => task(),
  });

  const noPwItems = controller.getItems();
  assert.equal(noPwItems[0].hasStoredPassword, false);
  assert.equal(noPwItems[1].hasStoredPassword, false);

  state.password = 'legacy-mem-pw';
  const memPwItems = controller.getItems();
  assert.equal(memPwItems[0].hasStoredPassword, true);
  assert.equal(memPwItems[1].hasStoredPassword, false);
});

test('Stryker 变异杀死: saveSingleGatewaySecret 写入失败禁写注册表、幂等去重写、用户名变更写与空删无命中守卫', async () => {
  clearRuntimeGatewaySecrets();
  const lsMap = new Map();
  let setCalls = 0;
  const countingStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => {
      setCalls += 1;
      lsMap.set(k, String(v));
    },
    removeItem: (k) => lsMap.delete(k),
  };

  // 1. 密钥库返回 false 时不得将 credentialRef 写入 localStorage
  const falseRes = await saveSingleGatewaySecret({
    gatewayUrl: 'http://10.0.0.9:9119',
    password: 'pw',
    secretBridge: { setGatewaySecret: async () => false },
    storage: countingStorage,
  });
  assert.equal(falseRes.ok, false);
  assert.deepEqual(loadGatewayConfigs(countingStorage), []);
  assert.equal(setCalls, 0);

  // 2. 空库传空密码不写盘不抛错
  const emptyClear = await saveSingleGatewaySecret({
    gatewayUrl: 'http://10.0.0.9:9119',
    password: '',
    secretBridge: { deleteGatewaySecret: async () => true },
    storage: countingStorage,
  });
  assert.equal(emptyClear.ok, true);
  assert.equal(setCalls, 0);

  // 3. 首次保存写 1 次；同字段重复保存写 0 次；仅 username 变更写 1 次
  const okBridge = { setGatewaySecret: async () => true, deleteGatewaySecret: async () => true };
  const firstSave = await saveSingleGatewaySecret({
    gatewayUrl: 'http://10.0.0.9:9119',
    password: 'pw-1',
    username: 'u1',
    secretBridge: okBridge,
    storage: countingStorage,
  });
  assert.equal(firstSave.ok, true);
  assert.equal(setCalls, 1);

  await saveSingleGatewaySecret({
    gatewayUrl: 'http://10.0.0.9:9119',
    password: 'pw-1',
    username: 'u1',
    secretBridge: okBridge,
    storage: countingStorage,
  });
  assert.equal(setCalls, 1);

  await saveSingleGatewaySecret({
    gatewayUrl: 'http://10.0.0.9:9119',
    password: 'pw-1',
    username: 'u2',
    secretBridge: okBridge,
    storage: countingStorage,
  });
  assert.equal(setCalls, 2);
  assert.equal(loadGatewayConfigs(countingStorage)[0].username, 'u2');
});

test('Stryker 变异杀死: hydrateSingleGatewaySecret 空白 URL 短路、同源多网关按 id 精确命中与用户名绑定裁剪', async () => {
  clearRuntimeGatewaySecrets();
  let bridgeCalls = 0;
  const spyBridge = {
    setGatewaySecret: async () => {
      bridgeCalls += 1;
      return true;
    },
    getGatewaySecret: async () => {
      bridgeCalls += 1;
      return 'should-not-read';
    },
  };
  assert.equal(
    await hydrateSingleGatewaySecret({ gatewayUrl: '   ', initialPassword: 'init', secretBridge: spyBridge }),
    'init',
  );
  assert.equal(await hydrateSingleGatewaySecret({ gatewayUrl: '   ', secretBridge: spyBridge }), '');
  assert.equal(bridgeCalls, 0);

  // 同源两台网关：指定 gatewayId='gw-2' 必须命中 gw-2 而非同源首个 gw-1
  const fileStore = new Map();
  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    filesystem: createPersistentFilesystem(fileStore),
  });
  const lsMap = new Map();
  const storage = createPersistentLocalStorage(lsMap);
  const env1 = JSON.stringify({
    v: 1,
    gatewayId: 'gw-1',
    material: { kind: 'password', username: 'alice', password: 'pw-gw-1' },
    binding: { origin: 'http://shared.local:9119' },
    updatedAt: 1,
    source: 'user',
  });
  const env2 = JSON.stringify({
    v: 1,
    gatewayId: 'gw-2',
    material: { kind: 'password', username: 'bob', password: 'pw-gw-2' },
    binding: { origin: 'http://shared.local:9119' },
    updatedAt: 1,
    source: 'user',
  });
  await bridge.setGatewaySecret?.('cred1_shared0001', env1);
  await bridge.setGatewaySecret?.('cred1_shared0002', env2);
  saveGatewayConfigs(
    [
      { id: 'gw-1', name: 'G1', url: 'http://shared.local:9119', enabled: true, routeKind: 'direct', username: 'alice', credentialRef: 'cred1_shared0001' },
      { id: 'gw-2', name: 'G2', url: 'http://shared.local:9119', enabled: true, routeKind: 'direct', credentialRef: 'cred1_shared0002' },
    ],
    storage,
  );
  clearRuntimeGatewaySecrets();
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://shared.local:9119',
      gatewayId: 'gw-2',
      storage,
      secretBridge: bridge,
    }),
    'pw-gw-2',
  );
  // matched 有 username='alice'，传入空白 username 应回退 matched.username
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://shared.local:9119',
      gatewayId: 'gw-1',
      username: '   ',
      storage,
      secretBridge: bridge,
    }),
    'pw-gw-1',
  );
  // matched 无 username，传入不匹配的 username='alice' 应因信封绑定拒绝而返回 ''
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://shared.local:9119',
      gatewayId: 'gw-2',
      username: 'alice',
      storage,
      secretBridge: bridge,
    }),
    '',
  );

  // 未匹配配置 (storage=null) 时，legacy 信封按 trimmed username 校验绑定
  const legacyEnv = JSON.stringify({
    v: 1,
    gatewayId: '__default__',
    material: { kind: 'password', username: 'alice', password: 'legacy-env-pw' },
    binding: { origin: 'http://127.0.0.1:9119' },
    updatedAt: 1,
    source: 'user',
  });
  const legacyBridge = {
    getGatewaySecret: async (k) => (k === 'gw-id:__default__' ? legacyEnv : null),
  };
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://127.0.0.1:9119',
      username: '  bob  ',
      storage: null,
      secretBridge: legacyBridge,
    }),
    '',
  );
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://127.0.0.1:9119',
      username: '  alice  ',
      storage: null,
      secretBridge: legacyBridge,
    }),
    'legacy-env-pw',
  );
  assert.equal(
    await hydrateSingleGatewaySecret({
      gatewayUrl: 'http://127.0.0.1:9119',
      username: '   ',
      storage: null,
      secretBridge: legacyBridge,
    }),
    'legacy-env-pw',
  );
});
