import { withDomGlobals } from './helpers/mobilePageFixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '../dist/i18n/index.js';
import { GatewayOnboardingFlow } from '../dist/components-react/onboarding/GatewayOnboardingFlow.js';
import { AddProviderDialog } from '../dist/components-react/settings/AddProviderDialog.js';
import { createHookDriver, findAll } from './helpers/reactHookDriver.mjs';

const get = (root, id) => findAll(root, n => n?.props?.['data-testid'] === id)[0];
for (const variant of ['desktop','mobile']) {
  for (const locale of ['zh-CN','en-US']) {
    test(variant+' '+locale+' first visit offers two paths and four cloud benefits before requesting any credentials', () => {
      setLocale(locale);
      const html = renderToStaticMarkup(React.createElement(GatewayOnboardingFlow, { variant, snapshot: {}, actions: {} }));
      assert.match(html,locale==='zh-CN'?/连接你的 Hermes agent/:/Connect your Hermes agent/);
      assert.match(html, /onboard-cloud-entry-btn/);
      assert.match(html, /onboard-(?:mobile-tab-)?direct"/);
      assert.doesNotMatch(html, /onboard-direct-host/);
      for(const phrase of (locale==='zh-CN'?['无需公网地址','端到端加密','快速远程连接','边缘节点加速']:['No public IP','End-to-end encryption','Fast remote access','Edge acceleration'])) assert.ok(html.includes(phrase),phrase);
    });
  }
  test(variant+' provider connection, model and assignments are separate navigable pages', () => withDomGlobals(() => {
    const driver=createHookDriver({});
    const snapshot={providerAdminBusy:false,subscriptionCatalog:{status:'ready',data:[]},providerViews:{status:'ready',data:[]}};
    const mounted=driver.mount(()=>React.createElement(AddProviderDialog,{open:true,editing:null,bots:[{profile:'default',displayName:'Main'}],defaultProfile:'default',snapshot,actions:{},onClose(){},presentation:'page',density:variant}));
    try {
      let root=mounted.tree;
      assert.ok(get(root,'provider-tab-custom'));
      assert.equal(get(root,'provider-probe-btn'),undefined);
      get(root,'provider-tab-custom').props.onClick();
      root=mounted.rerender();
      assert.ok(get(root,'provider-probe-btn'));
      assert.equal(get(root,'provider-save-btn'),undefined);
      assert.equal(get(root,'custom-endpoint-make-default-switch'),undefined);
      assert.equal(get(root,'provider-next-model').props.disabled,true);
      for (const [field,value] of [['name','Studio'],['url','https://local.example/v1'],['key','example']]) {
        findAll(root,n=>n?.props?.id==='provider-endpoint-'+field && n.props.onChange)[0].props.onChange({target:{value}});
        root=mounted.rerender();
      }
      assert.ok(!get(root,'provider-next-model').props.disabled);
      get(root,'provider-next-model').props.onClick();
      root=mounted.rerender();
      assert.equal(get(root,'provider-probe-btn'),undefined);
      findAll(root,n=>n?.props?.placeholder==='gpt-5.4' && n.props.onChange)[0].props.onChange({target:{value:'chat'}});
      root=mounted.rerender();
      assert.ok(!get(root,'provider-next-bots').props.disabled);
      get(root,'provider-next-bots').props.onClick();
      root=mounted.rerender();
      assert.ok(get(root,'provider-save-btn'));
      assert.ok(get(root,'custom-endpoint-make-default-switch'));
      get(root,'provider-step-back').props.onClick();
      root=mounted.rerender();
      assert.ok(get(root,'provider-next-bots'));
    } finally {mounted.unmount()}
  }));
}

test('editing credentials invalidates discovery and its auto-selected model', async () => {
  const { formReducer } = await import('../dist/components-react/settings/providerDialogLogic.js');
  const ready = { probe:{ kind:'ok',models:['A'] }, draft:{baseUrl:'https://a.example',model:'A',models:['A']} };
  for (const patch of [{baseUrl:'https://b.example'},{apiKey:{kind:'set',value:'fixture'}}]) {
    const next = formReducer(ready,{type:'field',patch});
    assert.equal(next.probe,undefined);
    assert.deepEqual(next.draft.models,[]);
    assert.equal(next.draft.model,'');
  }
});
