import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InteractivePromptHost, setLocale } from '../dist/index.js';
import { Select } from '../dist/components-react/primitives/Select.js';
import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';

function mount(surface, prompt, extras = {}) {
  const replies = [];
  const props = {
    surface, prompts: [{ canonicalKey:'p', createdAtMs:101, status:'open', ...prompt }],
    onReply: async (_, p) => { replies.push(p); }, ...extras,
  };
  const view = createHookDriver({}, { shallowComponents: [Select] }).mount(() => React.createElement(InteractivePromptHost, props));
  const get = name => findByTestId(view.tree, 'interactive-' + name)?.props;
  const click = async name => {
    const b = get(name);
    assert.ok(b && !b.disabled, 'enabled ' + name);
    await b.onClick();
    await flushMicrotasks();
    view.rerender();
  };
  return { get, click, props, view, replies };
}
const choices = ['session', 'workspace_session', 'always', 'deny', 'once'];
for (const surface of ['desktop-dock','mobile-dock']) {
  test(surface + ' 选择范围不提交，永久需额外确认，取消或收起不能扩大范围', async () => {
    setLocale('zh-CN');
    for (const choice of choices) {
      const {get, click, view, replies} = mount(surface, {kind:'approval', choices, command:'npm run build --workspace @flux/ui', toolName:'terminal'});
      const select = get('scope');
      assert.equal(select.value, 'once');
      assert.equal(select.density, surface === 'mobile-dock' ? 'mobile' : 'desktop');
      const opts = select.groups[0].options;
      assert.deepEqual(opts.map(o => o.value).sort(), ['always','once','session','workspace_session']);
      for (const opt of opts) {
        assert.ok(renderToStaticMarkup(select.renderOption(opt)).includes(opt.label));
        assert.ok(renderToStaticMarkup(select.renderValue(opt.value, opt)).includes(opt.label));
      }
      if (choice !== 'deny') select.onChange(choice);
      view.rerender();
      assert.equal(replies.length,0);
      await click('approval-'+choice);
      if (choice === 'always') {
        assert.equal(replies.length,0);
        assert.equal(get('scope'),undefined);
        await click('always-back');
        assert.equal(replies.length,0);
        await click('approval-always');
        await click('card-collapse');
        await click('card-expand');
        assert.equal(get('always-confirm'),undefined);
        assert.equal(replies.length,0);
        get('scope').onChange('always');
        view.rerender();
        await click('approval-always');
        await click('always-confirm');
      }
      assert.deepEqual(replies,[{kind:'approval',choice}]);
    }
  });
}
test('仅呈现网关允许的决策，缩减权限或切换请求后丢弃过期确认', async () => {
  const {props,click,get,view,replies} = mount('desktop-dock',{kind:'approval',choices:['always','deny'],description:'Confirm'});
  assert.equal(get('scope'),undefined);
  assert.equal(get('approval-once'),undefined);
  await click('approval-always');
  props.prompts[0]={...props.prompts[0],choices:['deny']};
  view.rerender();
  assert.equal(get('always-confirm'),undefined);
  assert.equal(get('approval-always'),undefined);
  assert.deepEqual(replies,[]);
  props.prompts[0]={...props.prompts[0],choices:['once','always']};
  view.rerender();
  assert.equal(get('approval-deny'),undefined);
  get('scope').onChange('always');view.rerender();await click('approval-always');
  props.prompts[0]={...props.prompts[0],command:'different'};view.rerender();
  assert.equal(get('always-confirm'),undefined);
  assert.equal(get('scope').value,'once');
  props.prompts[0].status='submitting';view.rerender();
  assert.equal(get('scope').disabled,true);
  assert.equal(get('approval-once').disabled,true);
  assert.deepEqual(replies,[]);
});

test('同一请求键换轮次后撤销确认，群聊权限范围与回复类型保持一致',async()=>{
  for (const group of [true,false]) {
    const {click,get,view,props,replies}=mount('desktop-dock',{
      kind:group?'group_action':'approval',actionKind:'approval',memberId:'m',taskId:'t',choices,
    });
    const prefix=group?'group-approve-':'approval-';
    assert.equal(get('scope').groups[0].options.some(o=>o.value==='workspace_session'),!group);
    for(const field of ['rpcId','executionGeneration','socketGeneration']){
      get('scope').onChange('always');view.rerender();
      await click(prefix+'always');
      assert.ok(get('always-confirm'));
      props.prompts[0]={...props.prompts[0],[field]:2};
      view.rerender();
      assert.equal(get('always-confirm'),undefined);
      assert.equal(get('scope').value,'once');
    }
    get('scope').onChange('always');view.rerender();
    await click(prefix+'always');
    assert.deepEqual(replies,[]);
    await click('always-confirm');
    assert.deepEqual(replies,[group?{kind:'group_action',action:'approve',choice:'always'}:{kind:'approval',choice:'always'}]);
  }
});
test('收起卡片或任务切换撤销群聊丢弃确认',async()=>{
  const {click,get,view,props,replies}=mount('mobile-dock',{kind:'group_action',actionKind:'retry',memberId:'m',taskId:'t',choices:[]});
  await click('group-discard-arm');
  await click('card-collapse');await click('card-expand');
  assert.equal(get('group-discard-confirm'),undefined);
  await click('group-discard-arm');
  props.prompts[0]={...props.prompts[0],taskId:'updated'};view.rerender();
  assert.equal(get('group-discard-confirm'),undefined);
  assert.deepEqual(replies,[]);
});
test('多选勾选其他必须补充内容，锁定失败能在原题重试',async()=>{
  const locks=[];
  const q={qid:'a',question:'Which?',choices:['unit'],multi_select:true};
  for (const multiple of [false,true]){
    const {click,get,view,replies}=mount('mobile-dock',{kind:'clarify',canonicalKey:'other-'+multiple,lockedAnswers:{},
      questions:multiple?[q,{...q,qid:'b'}]:[q]},{
        onLockClarifyAnswer:async(_,key,answer)=>{locks.push([key,answer]);if(locks.length===1)throw Error('rpc failed');}
      });
    await click('choice-0');await click('choice-other');
    const action=multiple?'clarify-next':'clarify-submit';
    await click(action);
    assert.ok(get('card-error'));assert.deepEqual(locks,[]);assert.deepEqual(replies,[]);
    findAll(view.tree,n=>n.type==='textarea')[0].props.onChange({currentTarget:{value:'lint'}});
    view.rerender();
    await click(action);
    if(multiple){
      assert.ok(get('card-error'));assert.equal(get('choice-0')['aria-pressed'],true);
      await click(action);
      assert.deepEqual(locks,[['a','unit, lint'],['a','unit, lint']]);
      assert.ok(get('clarify-submit'));assert.deepEqual(replies,[]);
    }else assert.equal(replies[0].singleAnswer,'unit, lint');
  }
});
test('折叠后清除凭据并恢复遮罩',async()=>{
  const {view,click,replies}=mount('desktop-dock',{kind:'credential',method:'secret',promptText:'Token'});
  const input=()=>findAll(view.tree,n=>n.type==='input')[0].props;
  input().onChange({currentTarget:{value:'example'}});
  findAll(view.tree,n=>n.props?.['aria-pressed']===false)[0].props.onClick();view.rerender();
  assert.equal(input().type,'text');assert.equal(input().value,'example');
  await click('card-collapse');await click('card-expand');
  assert.equal(input().type,'password');assert.equal(input().value,'');assert.deepEqual(replies,[]);
});
test('提问逐题前进和回看，未锁定草稿可修改，最后合并多选结果',async()=>{
  const {get,click,replies,view}=mount('mobile-dock',{kind:'clarify',canonicalKey:'step-qa',lockedAnswers:{},questions:[
    {qid:'a',question:'部署到哪里？',choices:['预发布环境','生产环境','仅本地验证']},
    {qid:'b',question:'验证哪些？',choices:['单元测试','端到端测试','构建检查','其他检查'],multi_select:true}
  ]});
  await click('clarify-next');
  assert.ok(get('card-error'));
  assert.equal(replies.length,0);
  await click('choice-0');await click('clarify-next');
  assert.equal(get('choice-0')['aria-pressed'],false);
  await click('choice-0');await click('choice-1');
  await click('clarify-prev');
  assert.equal(get('choice-0')['aria-pressed'],true);
  await click('choice-2');await click('clarify-next');
  assert.equal(get('choice-1')['aria-pressed'],true);
  assert.equal(findAll(view.tree,n=>n.props?.['data-multi']===true).length>0,true);
  assert.deepEqual(replies,[]);
  await click('clarify-submit');
  assert.deepEqual(replies,[{kind:'clarify',answers:{a:'仅本地验证',b:'单元测试, 端到端测试'}}]);
});
test('命令高亮与复制保留空格、换行和原文，剪贴板失败不触发审批',async()=>{
 const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 const command="npm run build  --workspace @flux/ui\n  echo '<b>'";
 const copied=[];
 try {
   for(const fail of [false,true]){
     Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:async text=>{if(fail)throw Error('denied');copied.push(text)}}}});
     const {click,get,replies}=mount('desktop-dock',{kind:'approval',choices:['once','deny'],command});
     await click('copy-command');
     assert.equal(get('copy-command')['data-result'],fail?'failed':'copied');
     assert.deepEqual(replies,[]);
   }
   assert.deepEqual(copied,[command]);
 } finally {if(nav)Object.defineProperty(globalThis,'navigator',nav);else delete globalThis.navigator}
});
