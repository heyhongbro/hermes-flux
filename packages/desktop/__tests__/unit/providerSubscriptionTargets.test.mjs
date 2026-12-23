import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsDataService } from '../../dist/renderer/services/settingsDataService.mjs';

function fixture() {
  const calls = [];
  const target = {gatewayId:'lab',profile:'pixel'};
  const view = {id:'codex',kind:'subscription',name:'Codex',logoutProfiles:['pixel'],agents:[
    {profile:'atlas',displayName:'Atlas',state:'ready',models:['a'],subscription:{inherited:true}},
    {profile:'pixel',displayName:'Pixel',state:'ready',models:['b'],subscription:{loggedIn:true}},
  ]};
  const state = {
    settingsGatewayId:'lab', settingsProfiles:{status:'idle'},profileName:'atlas', gatewayUrl:'https://lab.example.test',
    profiles:view.agents.map(a=>({name:a.profile,displayName:a.displayName,gatewayId:'lab'})),
    settingsProviderViews:{status:'ready',data:[view]},settingsSubscriptionCatalog:{status:'idle'},
    settingsCustomEndpoints:{status:'idle'},settingsEndpointProfiles:{},settingsEndpointFailures:[],
    settingsProviderAdminBusy:false,settingsSection:'providers', isSettingsOpen:false,
  };
  const service = createSettingsDataService({
    getState:()=>state, getGatewayConfigs:()=>['lab','work'].map(id=>({id,name:id,url:'https://'+id+'.example.test',enabled:true})),
    getEffectiveUrl:url=>url, getDesktopApi:()=>undefined, getGatewayClient:()=>null,
    render(){}, showToast(){}, fetchProfiles:async()=>{},getCurrentTicket:()=>'', describeRpcError:String,
    bootLog:{warn(){}},t:(key,args)=>key+JSON.stringify(args??{}),
  });
  const controller = service.getProviderAdminController();
  for (const key of ['startLogin','pollLogin','submitLoginCallback','cancelLogin','logoutOauth','useMainModel']) {
    controller[key] = async (...args) => {
      calls.push([key,...args]);
      return key==='useMainModel' && !args[1].confirmExpensive
        ? {ok:false,confirmRequired:true,confirmMessage:'cost'} : {ok:true,status:'approved'};
    };
  }
  return {target,view,state,actions:service.createSettingsActions(),calls};
}

test('subscription login, PKCE, cancel and polling stay on the selected BOT and stop after gateway change', async () => {
  const {target,state,actions,calls} = fixture();
  const login = actions.bindSubscription(target,'codex');
  assert.equal((await login.onStartLogin('other')).ok,false);
  await login.onStartLogin('codex');
  await login.onPollLogin('codex','one');
  await login.onSubmitLoginCallback('codex','one','callback');
  await login.onCancelLogin('one');
  assert.deepEqual(calls,[
    ['startLogin','pixel','codex'], ['pollLogin','pixel','codex','one'],
    ['submitLoginCallback','pixel','codex','one','callback'], ['cancelLogin','pixel','one'],
  ]);
  state.settingsGatewayId = 'work';
  assert.equal((await login.onStartLogin('codex')).ok,false);
  assert.equal((await login.onPollLogin('codex','one')).status,'cancelled');
  assert.equal((await login.onSubmitLoginCallback('codex','one','code')).ok,false);
  await login.onCancelLogin('one');
  login.onReloadProviders();
  assert.equal(calls.length,4);
});

test('default model selection validates the target catalog and asks for expensive model confirmation', async () => {
  const {target,actions,calls} = fixture();
  assert.equal((await actions.onActivateProvider('codex','a',true,target)).ok,false);
  assert.equal((await actions.onActivateProvider('codex','b',false,target)).message,'cost');
  assert.equal((await actions.onActivateProvider('codex','b',true,target)).ok,true);
  assert.deepEqual(calls.map(([op,profile,payload])=>[op,profile,payload.model,payload.confirmExpensive]),
    [['useMainModel','pixel','b',false],['useMainModel','pixel','b',true]]);
});

test('logout is owner-only, checks inheritance, and revalidates after confirmation',async()=>{
  const {target,view,state,actions,calls}=fixture();
  assert.equal((await actions.onLogoutProvider('codex',{...target,profile:'atlas'})).ok,false);
  view.agents[0].state='active';
  assert.equal((await actions.onLogoutProvider('codex',target)).ok,false);
  view.agents[0].state='ready';
  const stale=actions.onLogoutProvider('codex',target);
  assert.match(state.confirmModal.message,/Atlas/);
  view.logoutProfiles=[];
  await state.confirmModal.onConfirm();
  assert.equal((await stale).ok,false);
  assert.equal((await actions.onLogoutProvider('codex')).ok,false);
  view.logoutProfiles=['pixel'];
  const cancelled=actions.onLogoutProvider('codex',target);
  state.confirmModal.onCancel();
  assert.ok((await cancelled).cancelled);
  const done=actions.onLogoutProvider('codex',target);
  await state.confirmModal.onConfirm();
  assert.equal((await done).ok,true);
  assert.deepEqual(calls,[['logoutOauth','pixel','codex']]);
});
