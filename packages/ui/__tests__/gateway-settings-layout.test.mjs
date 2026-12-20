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
    assert.ok(single.includes('gateway-cloud-login-btn'));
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
  assert.match(auth, /<button(?=[^>]*onboard-send-otp-btn)(?=[^>]*data-density="mobile")[^>]*>/);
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
