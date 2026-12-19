import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MobileSettingsPage, setLocale } from '../dist/index.js';
import { SettingsModal } from '../dist/components-react/settings/SettingsModal.js';
import { Select } from '../dist/components-react/primitives/Select.js';
import { SegmentedControl } from '../dist/components-react/patterns/SegmentedControl.js';
import { createHookDriver, findAll } from './helpers/reactHookDriver.mjs';

const fontPrefs = {uiFont:'inter',monoFont:'jetbrains-mono',sizeScale:'medium'};
const variants = ['surf-ribbon','torus-mesh','mobius-band'];
const themes = ['obsidian-gold','jade-white'];
const prefs = ['dark','light','system'];
function page(mobile, actions, overrides={}, appearancePref='system') {
  const snapshot = { isOpen:true, section:'appearance', theme:'obsidian-gold', locale:'zh',
    gateway:{status:'connected',url:'',username:''}, providerViews:{status:'ready',data:[]},
    activityVariant:'torus-mesh', fontPrefs, conversationWidth:'wide', ...overrides };
  return mobile
    ? React.createElement(MobileSettingsPage, {open:true, snapshot, subpage:'appearance',
        settingsActions:actions, appearancePref, onSetAppearancePreference:actions.onMobile,
        onSelectSubpage:assert.fail, onClose:assert.fail})
    : React.createElement(SettingsModal,{snapshot,actions});
}
function mount(element) {
  const driver = createHookDriver({}, {shallowComponents:[Select,SegmentedControl]});
  const view = driver.mount(()=>element);
  return { view, buttons: key=>findAll(view.tree,n=>n.type==='button' && typeof n.props[key]==='string') };
}
for (const mobile of [false,true]) {
  const density = mobile ? 'mobile' : 'desktop';
  const attr = mobile ? 'data-appearance-opt' : 'data-theme-option';
  const ids = mobile ? prefs : themes;
  test(density+' appearance shares 2.0 layout with real samples, localized names and scoped settings',()=>{
    for (const en of [false,true]) {
      setLocale(en?'en-US':'zh-CN');
      const html=renderToStaticMarkup(page(mobile, {}, {theme:'ayu-light'}));
      assert.ok(html.includes('data-appearance-settings="'+density+'"'));
      assert.ok(html.includes('--card:#ffffff'));
      assert.equal(html.split('data-theme-preview=').length-1,ids.length);
      for(const id of ids) assert.ok(html.includes(attr+'="'+id+'"'));
      for(const id of variants) assert.ok(html.includes('data-activity-preview="'+id+'"'));
      for(const anchor of ['theme','activity','font-size','ui-font','code-font','conversation-width']) {
        const expected=!mobile||['theme','activity','font-size'].includes(anchor);
        assert.equal(html.split('data-settings-anchor="'+anchor+'"').length-1,Number(expected),anchor);
      }
      assert.ok(html.includes(en?'Aurora Ribbon':'极光绸浪'));
      assert.ok(html.includes(en?'Light':'浅色'));
      assert.doesNotMatch(html,/settings\.activity|settings-gateway-scope-select/);
    }
    setLocale('zh-CN');
  });

  test(density+' preview choices dispatch exactly once and preserve independent preferences',()=>{
    const calls=[];
    const push=key=>value=>calls.push([key,value]);
    const {view,buttons}=mount(page(mobile,{
      onThemeChange:mobile?assert.fail:push('theme'),onMobile:mobile?push('theme'):assert.fail,
      onActivityVariantChange:push('activity'),onFontPrefsChange:push('font'),
      onConversationWidthChange:push('width')
    },{theme:'ayu-light'}));
    assert.deepEqual(calls,[]);
    const skins=buttons(attr), motions=buttons('data-activity-variant');
    for(const [nodes,key,values,selected] of [[skins,attr,ids,mobile?'system':'jade-white'],[motions,'data-activity-variant',variants,'torus-mesh']]){
      assert.deepEqual(nodes.map(n=>n.props[key]),values);
      assert.deepEqual(nodes.filter(n=>n.props['aria-checked']).map(n=>n.props[key]),[selected]);
      assert.deepEqual(nodes.filter(n=>n.props.tabIndex===0).map(n=>n.props[key]),[selected]);
      for(const node of nodes)node.props.onClick();
    }
    assert.deepEqual(calls.splice(0),[...ids.map(id=>['theme',id]),...variants.map(id=>['activity',id])]);
    const segments=findAll(view.tree,n=>n.type===SegmentedControl);
    assert.equal(segments.length,mobile?1:2);
    for(const sizeScale of ['small','medium','large']){
      segments[0].props.onChange(sizeScale);
      assert.deepEqual(calls.splice(0),[['font',{...fontPrefs,sizeScale}]]);
    }
    const fonts=findAll(view.tree,n=>n.type===Select);
    assert.equal(fonts.length,mobile?0:2);
    if(!mobile){
      for(const [i,key] of ['uiFont','monoFont'].entries()){
        const option=fonts[i].props.groups[0].options.find(o=>o.value!==fontPrefs[key]);
        fonts[i].props.onChange(option.value);
        assert.deepEqual(calls.splice(0),[['font',{...fontPrefs,[key]:option.value}]]);
      }
      for(const width of ['narrow','wide','full'])segments[1].props.onChange(width);
      assert.deepEqual(calls.splice(0),['narrow','wide','full'].map(v=>['width',v]));
    }
    view.unmount();
  });

  test(density+' read-only appearance choices cannot take input',()=>{
    const {view, buttons}=mount(page(mobile, {}, {activityVariant:undefined}));
    const options=[...buttons(attr),...buttons('data-activity-variant')];
    assert.equal(options.length,ids.length+3);
    assert.ok(options.every(n=>n.props.disabled));
    assert.equal(buttons('data-activity-variant')[0].props['aria-checked'],true);
    assert.ok(findAll(view.tree,n=>n.type===Select||n.type===SegmentedControl).every(n=>n.props.disabled));
    view.unmount();
  });
}
test('mobile keeps the chosen preference independent of the effective system palette',()=>{
  for (const choice of prefs) for(const theme of themes) {
    const {view,buttons}=mount(page(true, {onMobile:assert.fail}, {theme}, choice));
    assert.deepEqual(buttons('data-appearance-opt').filter(n=>n.props['aria-checked']).map(n=>n.props['data-appearance-opt']),[choice]);
    view.unmount();
  }
});

test('preview groups move focus and selection together and leave unrelated keys alone', () => {
  const calls = [];
  const {view,buttons} = mount(page(true, {onMobile:v=>calls.push(v)}));
  const radios = buttons('data-appearance-opt');
  const focused = [];
  const group = {querySelectorAll:()=>elements};
  const elements = radios.map((node,i)=>({
    parentElement:group, focus:()=>focused.push(i), click:node.props.onClick,
  }));
  for (const [key,from,to] of [['ArrowRight',2,0],['ArrowLeft',0,2],['Home',2,0],['End',0,2],
      ['ArrowUp',2,1],['ArrowDown',1,2],['Tab',2,-1]]) {
    let prevented = false;
    radios[from].props.onKeyDown({key, currentTarget:elements[from], preventDefault:()=>{prevented=true;}});
    assert.equal(prevented,to!==-1);
    assert.deepEqual(focused.splice(0),to===-1?[]:[to]);
    assert.deepEqual(calls.splice(0),to===-1?[]:[prefs[to]]);
  }
  view.unmount();
});

test('both system font values and menus follow the settings language', () => {
  try {
    for(const [locale,system,mono] of [['en-US','System','System Mono'],['zh-CN','系统','系统等宽']]) {
      setLocale(locale);
      const props={fontPrefs:{...fontPrefs,uiFont:'system',monoFont:'system-mono'}};
      const html=renderToStaticMarkup(page(false,{},props));
      for(const text of [system,mono])assert.ok(html.includes('>'+text+'</span>'),text);
      const {view}=mount(page(false,{},props));
      const choices=findAll(view.tree,n=>n.type===Select);
      assert.equal(choices.length,2);
      for(const [index,choice] of choices.entries()){
        const options=choice.props.groups[0].options;
        assert.equal(options.find(o=>o.value==='system-mono').label,mono);
        if(!index)assert.equal(options.find(o=>o.value==='system').label,system);
      }
      view.unmount();
    }
  } finally { setLocale('zh-CN'); }
});
