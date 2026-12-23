import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MobileSettingsPage, setLocale} from '../dist/index.js';
import {SettingsModal} from '../dist/components-react/settings/SettingsModal.js';
import {GatewaySettingsPanel} from '../dist/components-react/settings/GatewaySettingsPanel.js';
import {GatewayManageSubpage} from '../dist/components-react/settings/GatewayManageSubpage.js';
import {GatewayDirectSubpage} from '../dist/components-react/settings/GatewayDirectSubpage.js';
import {OnboardingCloudAuthStep} from '../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js';
import {Switch} from '../dist/components-react/primitives/Switch.js';
import {createHookDriver, findAll} from './helpers/reactHookDriver.mjs';

const item={id:'local', installId:'office', enabled:true, status:'connected', name:'Studio',
  routeKind:'direct', url:'https://studio.example', latencyMs:24};
const data={isOpen:true,section:'gateway',locale:'zh',theme:'ayu-dark',providerViews:{status:'ready',data:[]},
  gateway:{status:'connected',url:'',username:''},fontPrefs:{sizeScale:'medium'},
  gateways:[{...item,isDefault:true},{...item,id:'two',installId:'else',status:'connecting'}],
  relayAccount:{status:'signed_in',devices:[],instances:[
    {instanceId:'one',displayName:'Studio',installId:'office',online:true},
    {instanceId:'three',displayName:'Remote',installId:'remote',online:false},
  ]}};
const binding={draft:{url:'',username:'',password:''}, onDraftChange:assert.fail, onTested:assert.fail, testedDraft:null};
function page(mobile,snapshot,actions) {
  return mobile ? React.createElement(MobileSettingsPage,{
    snapshot, settingsActions:actions, open:true,subpage:'gateway',appearancePref:'dark',
    onSelectSubpage:assert.fail,onClose:assert.fail,
  }) : React.createElement(SettingsModal,{snapshot,actions});
}
for(const mobile of [false,true]){
  const density=mobile?'mobile':'desktop';
  test(density+' gateway shows account before merged resources, labels switches and disables read-only controls',()=>{
    setLocale('zh-CN');
    const html=renderToStaticMarkup(page(mobile,data,{onAddGateway:assert.fail}));
    assert.ok(html.includes('--card:#191a1e'));
    assert.ok(html.includes('data-gateway-settings="'+density+'"'));
    const list=html.indexOf('data-testid="gateway-list"');
    const account = html.indexOf('data-settings-anchor="cloud-account"');
    assert.ok(account > 0 && list > account, 'cloud account precedes merged list');
    for (const url of ['', 'https://legacy.example']) {
      const empty = renderToStaticMarkup(page(mobile, {
        ...data, gateway: { ...data.gateway, url }, gateways: [], relayAccount: { status: 'signed_out' },
      }, {}));
      const pitch = empty.indexOf('gateway-cloud-login-btn');
      assert.ok(pitch > 0 && empty.indexOf('gateway-empty-list') > pitch);
      assert.ok(empty.includes(url ? 'settings-gateway-url' : 'gateway-empty-hero'));
    }
    assert.match(html,/data-testid="gateway-list-count"[^>]*>3<\/span>/);
    assert.equal(html.split('data-testid="gateway-item-').length-1,3);
    assert.ok(!html.includes('settings-gateway-scope-select'));
    assert.ok(!html.includes('data-testid="gateway-item-relay_one"'));
    for(const id of ['local','two','relay_three']){
      const tag=html.match(/<button[^>]+>/g).find(b=>b.includes('data-testid="gateway-enable-switch-'+id+'"'));
      assert.ok(tag?.includes('disabled=""'),id);
      assert.ok(tag.includes('data-density="'+density+'"'));
      assert.ok(tag.includes(id==='relay_three'?'Remote':'Studio'));
    }
    const single=renderToStaticMarkup(page(mobile,{...data,theme:'jade-white',gateways:[item],relayAccount:{status:'signed_out'}},{}));
    assert.ok(single.includes('--card:#ffffff'));
    const login = single.match(/<button[^>]*data-testid="gateway-cloud-login-btn"[^>]*>/)?.[0];
    assert.ok(login);
    assert.match(login, mobile ? /data-action-size="true"/ : /\bh-8\b/);
    assert.doesNotMatch(single,/gateway-default-badge-/);
  });
  test(density+' gateway activation and opening the details of a namesake are independent',async()=>{
    const calls=[];
    const actions={onSelectSettingsGateway:assert.fail,onToggleGatewayEnabled:async(...args)=>calls.push(args)};
    const driver=createHookDriver({}, {shallowComponents:[Switch]});
    const view=driver.mount(()=>React.createElement(GatewaySettingsPanel,{snapshot:data,actions,gateway:binding,
      mobileShell:mobile?{onNestedNavChange:()=>{}}:undefined}));
    const byId=id=>findAll(view.tree,n=>n.props?.['data-testid']===id);
    const target=byId('gateway-enable-switch-local')[0];
    assert.equal(target.props.density,density);
    assert.equal(byId('gateway-enable-switch-two')[0].props.disabled,true);
    target.props.onCheckedChange(false);
    await Promise.resolve();
    assert.deepEqual(calls,[['local',false]]);
    byId(mobile?'gateway-manage-btn-two':'gateway-row-body-two')[0].props.onClick();
    view.rerender();
    assert.equal(byId('gateway-manage-subpage-two').length,1);
    assert.deepEqual(calls,[['local',false]]);
    view.unmount();
  });
}

test('mobile gateway forms provide touch-sized password controls and account login', () => {
  const common = { onBack: assert.fail };
  const direct = renderToStaticMarkup(React.createElement(GatewayDirectSubpage, {
    ...common, hideBackHeader: true, onSubmit: assert.fail,
  }));
  assert.match(direct, /<button(?=[^>]*hf-onboard-pass-eye)(?=[^>]*data-density="mobile")[^>]*>/);
  const auth = renderToStaticMarkup(React.createElement(OnboardingCloudAuthStep, {
    ...common, snapshot: { ...data, relayAccount: {status: 'signed_out'} }, actions: {},
    isMobile: true, embeddedInSettings: true, onAuthenticated: assert.fail,
  }));
  for (const id of ['onboard-send-otp-btn', 'onboard-toggle-auth-mode']) {
    const button = auth.match(/<button[^>]+>/g).find(tag => tag.includes('data-testid="' + id + '"'));
    assert.match(button, /data-density="mobile"/);
    assert.match(button, /data-action-size="true"/);
  }
});

test('multiple addresses keep the pinned route, URL and touch actions together on mobile', () => {
  const label = 'Office gateway at the end of a very long corridor';
  const endpoints = [{ id: 'desk', kind: 'lan', enabled: true, url: item.url, label },
    { id: 'other', kind: 'public', enabled: true, url: 'https://remote.example' }];
  const html = renderToStaticMarkup(React.createElement(GatewayManageSubpage, {
    gateway: { ...item, endpoints, routePolicy: 'pinned:desk' }, mobileSheet: true, hideBackHeader: true,
    cloudSignedIn: false, canRemove: true, actions: {}, onBack: assert.fail, onBindRelay: assert.fail,
    onOpenCredentials: assert.fail, onOpenRemoveConfirm: assert.fail,
  }));
  assert.ok(html.includes('gateway-open-addresses'));
  const mounted=createHookDriver({}, {shallowComponents:[Switch]}).mount(()=>React.createElement(GatewayManageSubpage,{
    gateway:{...item,endpoints,routePolicy:'pinned:desk'},mobileSheet:true, hideBackHeader:true, actions:{},cloudSignedIn:true,
    onBack:assert.fail,onBindRelay:assert.fail,onOpenCredentials:assert.fail,onOpenRemoveConfirm:assert.fail,
  }));
  const get=id=>findAll(mounted.tree,n=>n.props?.['data-testid']===id);
  assert.equal(get('gateway-manage-add-address-btn').length,0);
  get('gateway-open-addresses')[0].props.onClick();
  mounted.rerender();
  assert.ok(findAll(mounted.tree,n=>n.props?.children===label).length);
  assert.equal(get('gateway-manage-add-address-btn').length,1);

  for (const id of ['desk', 'other']) {
    assert.equal(get('gateway-manage-edit-addr-'+id).length,1);
    assert.equal(get('gateway-manage-pin-addr-'+id).length,0);
    assert.equal(get('gateway-manage-del-addr-'+id).length,0);
  }
  assert.ok(findAll(mounted.tree,n=>n.props?.children===item.url && n.props?.className?.includes('break-all')).length);
  get('gateway-manage-edit-addr-desk')[0].props.onClick();
  mounted.rerender();
  assert.equal(get('gateway-address-subpage').length,1);
  assert.equal(get('gateway-manage-pin-addr-desk').length,1);
  assert.equal(get('gateway-manage-del-addr-desk').length,1);
  mounted.unmount();
});

test('mobile pairing presents both methods, refresh changes both copy payloads', async()=>{
 const {CloudBindGatewaySection}=await import('../dist/components-react/settings/CloudBindGatewaySection.js');
 const copies=[];
 let key='demo-previous', remaining=60;
 const {SegmentedControl}=await import('../dist/components-react/patterns/SegmentedControl.js');
 const mounted=createHookDriver({}, {shallowComponents:[SegmentedControl]}).mount(()=>React.createElement(CloudBindGatewaySection,{
   density:'mobile',showBothMethods:true,bindTab:'agent',activeBindingCode:{preAuthKey:key},bindingRemainingSec:remaining,
   onCopy:(id,text)=>copies.push([id,text]),onBindTabChange:assert.fail,
 }));
 try {
   const get=id=>findAll(mounted.tree,n=>n.props?.['data-testid']===id)[0];
   for(const code of ['demo-previous','demo-next']){
     key=code;mounted.rerender();
     for(const id of ['cloud-copy-agent-prompt-btn','cloud-copy-up-btn']){
       assert.ok(get(id),id);get(id).props.onClick();
       assert.ok(copies.at(-1)[1].includes(code));
     }
   }
   assert.equal(copies.length,4);
   assert.ok(!copies[3][1].includes('demo-previous'));
   findAll(mounted.tree,n=>n.type===SegmentedControl)[0].props.onChange('win');
   mounted.rerender();
   get('cloud-copy-win-up-btn').props.onClick();
   assert.equal(copies.at(-1)[1], "'demo-next' | hermes-flux-relay up --auth-key-stdin");
   remaining=0;
   mounted.rerender();
   for (const id of ['cloud-copy-agent-prompt-btn','cloud-copy-win-up-btn','cloud-copy-code-btn']) {
     assert.equal(get(id).props.disabled,true,id);
   }
 }finally{mounted.unmount()}
});

test('mobile pairing opens credentials for the merged direct gateway after discovery', async()=>{
  const {OnboardingPluginWizardStep}=await import('../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js');
  const driver=createHookDriver({}, {shallowComponents:[Switch,OnboardingPluginWizardStep]});
  const view=driver.mount(()=>React.createElement(GatewaySettingsPanel,{snapshot:data,actions:{},gateway:binding,mobileShell:{onNestedNavChange:()=>{}}}));
  const byId=id=>findAll(view.tree,n=>n.props?.['data-testid']===id);
  try{
    byId('gateway-add-btn')[0].props.onClick();view.rerender();
    byId('gateway-choice-relay-btn')[0].props.onClick();view.rerender();
    findAll(view.tree,n=>n.type===OnboardingPluginWizardStep)[0].props.onSelectGatewayForLogin('relay_one');
    view.rerender();
    assert.equal(byId('gateway-reauth-form-local').length,1);
    assert.equal(byId('gateway-reauth-form-two').length,0);
  }finally{view.unmount()}
});

test('a direct save resolving after back cannot dismiss the next pairing sheet',async()=>{
  let nav;
  const driver=createHookDriver({}, {shallowComponents:[Switch,GatewayDirectSubpage]});
  const view=driver.mount(()=>React.createElement(GatewaySettingsPanel,{snapshot:data,actions:{onAddGateway:async()=>({ok:true})},gateway:binding,mobileShell:{onNestedNavChange:v=>{nav=v}}}));
  const byId=id=>findAll(view.tree,n=>n.props?.['data-testid']===id);
  try{
    byId('gateway-add-btn')[0].props.onClick();view.rerender();
    byId('gateway-choice-local-btn')[0].props.onClick();view.rerender();
    const direct=findAll(view.tree,n=>n.type===GatewayDirectSubpage)[0].props;
    const pending=direct.onSubmit({url:item.url});
    nav.onBack();view.rerender();
    byId('gateway-choice-relay-btn')[0].props.onClick();view.rerender();
    assert.equal(byId('gateway-relay-subpage').length,1);
    assert.equal((await pending).ok,true);
    direct.onBack();view.rerender();
    assert.equal(byId('gateway-relay-subpage').length,1);
  }finally{view.unmount()}
});

test('desktop GatewayRouteSection splits route policy and direct addresses across all 6 states with 20px icon alignment', async () => {
  const { GatewayRouteSection } = await import('../dist/components-react/settings/GatewayRouteSection.js');
  setLocale('zh-CN');
  const calls = [];
  const baseProps = {
    gateway: { ...item, hasRelay: false, endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.10:9119', enabled: true }] },
    density: 'desktop',
    cloudSignedIn: false,
    hasRelay: false,
    isEnabled: true,
    busy: false,
    directEndpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.10:9119', enabled: true }],
    normalizedPolicy: 'auto',
    policyDescKey: 'settings.gatewayRoutePolicyDescAuto',
    undoDelete: null,
    normalizeUrl: (u) => u.trim().replace(/\/+$/, ''),
    onChangePolicy: (p) => calls.push(['policy', p]),
    onAddAddress: () => calls.push(['add']),
    onEditAddress: (ep) => calls.push(['edit', ep.id]),
    onRemoveAddress: (ep) => calls.push(['remove', ep.id]),
    onUndoRemoveAddress: () => calls.push(['undo']),
    onBindRelay: () => calls.push(['bind']),
    onOpenCloudLogin: () => calls.push(['login']),
  };

  // 1) Not signed in + no plugin
  const s1 = renderToStaticMarkup(React.createElement(GatewayRouteSection, baseProps));
  assert.match(s1, /data-testid="gateway-desktop-route-section"/);
  assert.match(s1, /data-testid="gateway-desktop-addresses-section"/);
  assert.match(s1, /data-testid="gateway-desktop-relay-unavail-hint"/);
  assert.match(s1, /h-5 shrink-0 items-center text-info/);
  assert.match(s1, /leading-5/);
  assert.match(s1, /未登录云账号且网关未安装中继插件/);

  // 2) Not signed in + plugin installed (verify onOpenCloudLogin callback)
  const loginDriver = createHookDriver();
  const loginMounted = loginDriver.mount(() =>
    React.createElement(GatewayRouteSection, {
      ...baseProps,
      gateway: { ...baseProps.gateway, pluginUpdate: { installed: true, phase: 'up_to_date' } },
    }),
  );
  const s2 = renderToStaticMarkup(loginMounted.tree);
  assert.match(s2, /未登录云账号，请先登录 Hermes Flux Cloud 后使用云端中继/);
  findAll(loginMounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-bind-relay-btn')[0].props.onClick();
  assert.deepEqual(calls.pop(), ['login']);
  loginMounted.unmount();

  // 3) Signed in + no plugin (direct online)
  const s3 = renderToStaticMarkup(React.createElement(GatewayRouteSection, {
    ...baseProps,
    cloudSignedIn: true,
    gateway: { ...baseProps.gateway, pluginUpdate: { installed: false, nativeManageSupported: true, phase: 'up_to_date' } },
  }));
  assert.match(s3, /该网关尚未安装中继插件/);
  assert.match(s3, /直接安装插件/);

  // 3b) Signed in + no plugin (offline)
  const s3Offline = renderToStaticMarkup(React.createElement(GatewayRouteSection, {
    ...baseProps,
    cloudSignedIn: true,
    gateway: { ...baseProps.gateway, status: 'offline' },
  }));
  assert.match(s3Offline, /当前直连地址离线/);
  assert.match(s3Offline, /手动安装插件/);

  // 4) Signed in + plugin installed unbound
  const s4 = renderToStaticMarkup(React.createElement(GatewayRouteSection, {
    ...baseProps,
    cloudSignedIn: true,
    gateway: { ...baseProps.gateway, pluginUpdate: { installed: true, phase: 'up_to_date' } },
  }));
  assert.match(s4, /已检测到中继插件，但尚未绑定到当前云账号/);

  // 4b) Signed in + stale hasRelay + confirmed missing plugin -> MUST lock relay and offer direct install
  const s4b = renderToStaticMarkup(React.createElement(GatewayRouteSection, {
    ...baseProps,
    cloudSignedIn: true,
    hasRelay: true,
    gateway: {
      ...baseProps.gateway,
      hasRelay: true,
      pluginUpdate: { installed: false, nativeManageSupported: true, phase: 'up_to_date' },
    },
  }));
  assert.match(s4b, /data-testid="gateway-desktop-relay-unavail-hint"/);
  assert.match(s4b, /该网关尚未安装中继插件/);
  assert.match(s4b, /直接安装插件/);
  const s4bRelayBtn = s4b.match(/<button[^>]*data-testid="gateway-desktop-route-opt-relay-only"[^>]*>.*?<\/button>/)?.[0] ?? '';
  assert.match(s4bRelayBtn, /aria-disabled="true"/);
  assert.match(s4bRelayBtn, /lucide-lock/);

  // 5) Pure cloud (0 direct endpoints)
  const s5 = renderToStaticMarkup(React.createElement(GatewayRouteSection, {
    ...baseProps,
    cloudSignedIn: true,
    hasRelay: true,
    directEndpoints: [],
    gateway: { ...baseProps.gateway, hasRelay: true, pluginUpdate: { installed: true, phase: 'up_to_date' } },
  }));
  assert.match(s5, /data-testid="gateway-desktop-direct-unavail-hint"/);
  assert.equal(s5.includes('gateway-desktop-relay-unavail-hint'), false);

  // 6) Pinned route override + undo banner + callback wiring
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayRouteSection, {
      ...baseProps,
      cloudSignedIn: true,
      directEndpoints: [
        baseProps.directEndpoints[0],
        { id: 'ep2', kind: 'public', url: 'https://remote.example', enabled: true },
      ],
      gateway: { ...baseProps.gateway, routePolicy: 'pinned:ep1', pluginUpdate: { installed: true, phase: 'up_to_date' } },
      undoDelete: { endpoint: baseProps.directEndpoints[0] },
    }),
  );
  try {
    const byId = (id) => findAll(mounted.tree, (n) => n.props?.['data-testid'] === id)[0];
    assert.ok(byId('gateway-desktop-pinned-override-hint'));
    assert.ok(byId('gateway-manage-undo-banner'));
    byId('gateway-manage-bind-relay-btn').props.onClick();
    byId('gateway-manage-add-address-btn').props.onClick();
    byId('gateway-manage-edit-addr-ep1').props.onClick();
    byId('gateway-manage-del-addr-ep1').props.onClick();
    byId('gateway-manage-undo-btn').props.onClick();
    byId('gateway-manage-pin-addr-ep1').props.onClick();
    assert.deepEqual(calls, [
      ['bind'],
      ['add'],
      ['edit', 'ep1'],
      ['remove', 'ep1'],
      ['undo'],
      ['policy', 'auto'],
    ]);
  } finally {
    mounted.unmount();
  }
});

test('GatewayPluginSection, GatewaySettingsDialogs, and mobile card containers render cleanly', async () => {
  const { GatewayPluginSection } = await import('../dist/components-react/settings/GatewayPluginSection.js');
  const { GatewaySettingsDialogs } = await import('../dist/components-react/settings/GatewaySettingsDialogs.js');
  const { SettingGroup } = await import('../dist/components-react/settings/SettingRow.js');
  const { GatewayCloudAccountCard } = await import('../dist/components-react/settings/GatewayCloudAccountCard.js');
  const { AppearanceSettingsPanel } = await import('../dist/components-react/settings/AppearanceSettingsPanel.js');
  setLocale('zh-CN');

  const pluginHtml = renderToStaticMarkup(React.createElement(GatewayPluginSection, {
    hideBackHeader: false,
    summary: {
      currentLabel: 'v0.1.0',
      versionHint: 'v0.1.0',
      badgeVariant: 'neutral',
      statusText: '最新',
      pluginBusy: false,
      actionButtons: React.createElement('button', { type: 'button' }, 'check'),
      stripNode: null,
      mobileBadge: null,
      mobileInlineSlot: null,
    },
  }));
  assert.match(pluginHtml, /data-settings-anchor="gateway-plugin-update"/);

  const dialogsHtml = renderToStaticMarkup(React.createElement(GatewaySettingsDialogs, {
    density: 'desktop',
    isMobileShell: false,
    hasSubpage: false,
    addChoiceOpen: true,
    onAddChoiceOpenChange: () => {},
    onChooseRelay: () => {},
    onChooseDirect: () => {},
    reauthTarget: item,
    reauthUser: 'admin',
    reauthPass: '',
    showReauthPass: false,
    reauthSubmitting: false,
    reauthError: null,
    onReauthClose: () => {},
    onReauthUserChange: () => {},
    onReauthPassChange: () => {},
    onToggleReauthPass: () => {},
    onSubmitReauth: () => {},
    removeTarget: item,
    removing: false,
    removeError: null,
    onRemoveClose: () => {},
    onConfirmRemove: () => {},
  }));
  assert.match(dialogsHtml, /data-testid="gateway-add-choice-dialog"/);
  assert.match(dialogsHtml, /data-testid="gateway-reauth-dialog"/);
  assert.match(dialogsHtml, /data-testid="gateway-remove-dialog"/);

  const mobileGroupHtml = renderToStaticMarkup(React.createElement(SettingGroup, {
    title: 'Test',
    density: 'mobile',
    children: React.createElement('div', null, 'Row'),
  }));
  assert.match(mobileGroupHtml, /rounded-panel border border-border-subtle bg-card/);

  const idleCardHtml = renderToStaticMarkup(React.createElement(GatewayCloudAccountCard, {
    relayAccount: { status: 'idle', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false },
    syncedGatewayCount: 0,
    onlineRelayCount: 0,
    mobileSheet: true,
    onOpenCloudLogin: () => {},
    onRefresh: async () => {},
    onOpenDevices: () => {},
    onLogout: async () => {},
  }));
  assert.match(idleCardHtml, /gateway-cloud-checking-card/);
  assert.match(idleCardHtml, /rounded-panel border border-border-subtle bg-card p-4/);

  const appearanceHtml = renderToStaticMarkup(React.createElement(AppearanceSettingsPanel, {
    snapshot: { ...data, activityVariant: 'surf-ribbon', fontPrefs: { uiFont: 'system', codeFont: 'system', sizeScale: 'medium' }, conversationWidth: 'wide' },
    actions: {},
    mobile: true,
  }));
  assert.match(appearanceHtml, /divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card/);
});
