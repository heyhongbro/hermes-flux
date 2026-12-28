import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GeneralSettingsPanel, MobileSettingsPage, DEFAULT_CONVERSATION_ORG_PREFS, LanguagePicker, Select, Switch, setLocale, t } from '../dist/index.js';
import { SettingRow } from '../dist/components-react/settings/SettingRow.js';
import { SegmentedControl } from '../dist/components-react/patterns/SegmentedControl.js';
import { createHookDriver, findAll } from './helpers/reactHookDriver.mjs';

const snapshot = {
  theme: 'jade-white', locale: 'zh', presenceLayout: 'stage', providerViews: { status: 'ready', data: [] },
  gateway: { status: 'connected' }, fontPrefs: { sizeScale: 'medium' },
};
const fields = [
  ['showDoneSection','show-done-section'],
  ['autoReopenOnSend','auto-reopen-on-send'],
  ['showGatewayBadge','show-gateway-badge'],
  ['showRowSubtitle','show-row-subtitle'],
];
function panel(mobile, actions, data, onSetConversationOrgPrefs) {
  const props = { snapshot: { ...snapshot, ...data } };
  return mobile ? React.createElement(MobileSettingsPage, {
    ...props, open:true, subpage:'general', appearancePref:'light', settingsActions:actions,
    onSetConversationOrgPrefs, onClose:assert.fail, onSelectSubpage:assert.fail,
  }) : React.createElement(GeneralSettingsPanel, { ...props, actions });
}
function mount(element) {
  const driver = createHookDriver({}, {shallowComponents:[LanguagePicker,Select,Switch,SettingRow,SegmentedControl]});
  return driver.mount(()=>element);
}

for (const mobile of [false,true]) {
  const density = mobile ? 'mobile' : 'desktop';
  test(density + ' general uses one panel, stable search targets and the existing locale', () => {
    for (const [locale, docLocale, expectedLabel] of [['zh', 'zh-CN', '简体中文'], ['en', 'en-US', 'English'], ['ja', 'ja-JP', '日本語']]) {
      setLocale(docLocale);
      const html = renderToStaticMarkup(panel(mobile, {}, {locale}));
      assert.match(html, new RegExp('data-general-settings="'+density+'"'));
      if (locale === 'zh') assert.ok(html.includes('显示列表副标题'));
      if (locale === 'en') assert.ok(html.includes(mobile ? 'Show Row Subtitles' : 'Show list subtitles'));
      assert.match(html, /id="settings-language-select"/);
      assert.match(html, /data-atom="select"/);
      assert.ok(html.includes(expectedLabel), `expected endonym ${expectedLabel} in ${locale}`);
      assert.doesNotMatch(html, /data-segmented-value="(?:zh|en)"/);
      for(const [,anchor] of fields) assert.equal(html.split('data-settings-anchor="'+anchor+'"').length,2);
      assert.equal(html.includes('data-settings-anchor="presence-layout"'),!mobile);
      assert.equal(html.includes('data-settings-anchor="follow-up-mode"'),!mobile);
      assert.doesNotMatch(html,/telemetry-opt-in-switch|settings-gateway-scope-select/);
      if (mobile) {
        assert.match(html,/--card:#ffffff/);
        assert.doesNotMatch(html,/m-settings-lang-pills|m-settings-card/);
      }
    }
    setLocale('zh-CN');
  });

  test(density + ' labels and switches emit one precise patch both ways without overwriting project IDs', () => {
    for (const value of [true,false]) {
      const patches = [];
      const orgPrefs = Object.freeze({...DEFAULT_CONVERSATION_ORG_PREFS,hiddenProjectIds:['p'],
        ...Object.fromEntries(fields.map(([field])=>[field,value]))});
      const push = patch => patches.push(patch);
      const specific = mobile && value;
      const view = mount(panel(mobile, {onConversationOrgPrefsChange:specific?assert.fail:push}, {orgPrefs}, specific?push:undefined));
      const switches = findAll(view.tree,n=>n.type===Switch);
      assert.equal(switches.length,4);
      for(const [i,[field,anchor]] of fields.entries()) {
        const [row] = findAll(view.tree,n=>n.type===SettingRow && n.props.anchorId===anchor);
        assert.equal(row.props.density,density);
        assert.equal(switches[i].props.checked,value);
        assert.equal(switches[i].props.density,density);
        row.props.onLabelActivate();
        assert.deepEqual(patches.splice(0),[{[field]:!value}]);
        switches[i].props.onCheckedChange(!value);
        assert.deepEqual(patches.splice(0),[{[field]:!value}]);
      }
      view.unmount();
    }
  });

  test(density + ' read-only prefs and privacy disable the control and the clickable label', () => {
    const view = mount(panel(mobile, {}, {telemetry:{enabled:true}}));
    const toggles = findAll(view.tree,n=>n.type===Switch);
    const labels = findAll(view.tree,n=>n.type===SettingRow && n.props.onLabelActivate);
    assert.equal(toggles.length,5);
    assert.equal(labels.length,5);
    assert.ok([...toggles,...labels].every(n=>n.props.disabled===true));
    assert.equal(toggles.at(-1).props.checked,true);
    if(!mobile) assert.equal(findAll(view.tree,n=>n.type===SegmentedControl).at(-1).props.disabled,true);
    view.unmount();
  });

  test(density + ' language, privacy and desktop-only segments remain independently controlled', () => {
    const log = [];
    const action = key=>value=>log.push([key,value]);
    const view = mount(panel(mobile, {
      onLocaleChange:action('lang'), onTelemetryToggle:action('privacy'),
      onPresenceLayoutChange:action('presence'), onFollowUpModeChange:action('follow'),
    }, {}));
    const pickers = findAll(view.tree,n=>n.type===LanguagePicker);
    assert.equal(pickers.length,1);
    assert.equal(pickers[0].props.density, density);
    pickers[0].props.onChange('en');
    pickers[0].props.onChange('zh-hant');
    pickers[0].props.onChange('ja');
    pickers[0].props.onChange('ar');
    pickers[0].props.onChange('zh');
    const controls = findAll(view.tree,n=>n.type===SegmentedControl);
    assert.equal(controls.length,mobile?0:2);
    const [privacy] = findAll(view.tree,n=>n.type===SettingRow && n.props.anchorId==='telemetry-opt-in');
    privacy.props.onLabelActivate();
    findAll(view.tree,n=>n.type===Switch).at(-1).props.onCheckedChange(true);
    assert.deepEqual(log.splice(0),[
      ['lang','en'],['lang','zh-hant'],['lang','ja'],['lang','ar'],['lang','zh'],
      ['privacy',true],['privacy',true],
    ]);
    if(!mobile) {
      assert.equal(controls[1].props.value,'steer');
      controls[0].props.onChange('dock');
      controls[1].props.onChange('queue');
      assert.deepEqual(log,[['presence','dock'],['follow','queue']]);
    }
    view.unmount();
  });
}

test('settings can opt into a card surface without changing default dialog styling', async () => {
  const { Dialog, DialogContent } = await import('../dist/components-react/primitives/Dialog.js');
  const render = (surface) => renderToStaticMarkup(React.createElement(Dialog, {open:true},
    React.createElement(DialogContent, {portal:false, surface}, 'Settings')));
  assert.match(render('card'), /\bbg-card\b/);
  assert.doesNotMatch(render('card'), /bg-popover|surface="card"/);
  assert.match(render(undefined), /\bbg-popover\b/);
});

test('desktop search keeps previous terms and names the same controls as the visible headings', async () => {
  const { SETTINGS_SEARCH_ENTRIES, filterSettingsEntries } = await import('../dist/components-react/settings/settingsModel.js');
  try {
    for (const language of ['zh-CN', 'en-US']) {
      setLocale(language);
      const html = renderToStaticMarkup(panel(false, {}, {}));
      for (const [id, title, previous] of [
        ['language','settings.languageTitle','settings.languageLabel'],
        ['presence-layout','settings.presenceTitle','settings.presenceLayout'],
        ['follow-up-mode','settings.followUpTitle','settings.followUpMode'],
      ]) {
        for (const query of [t(title),t(previous)]) {
          const hits = filterSettingsEntries(SETTINGS_SEARCH_ENTRIES, query, t).filter(entry => entry.id === id);
          assert.deepEqual(hits.map(entry=>entry.labelKey), [title], query);
        }
        assert.ok(html.includes('aria-label="' + t(title) + '"'), t(title));
      }
    }
  } finally {
    setLocale('zh-CN');
  }
});

test('desktop general separates groups and adjacent rows without adding padding to each switch', () => {
  for (const hasPrivacy of [true, false]) {
    const data = hasPrivacy ? {telemetry:{enabled:true}} : {};
    const html = renderToStaticMarkup(panel(false, {}, data));
    const count = hasPrivacy ? 3 : 2;
    assert.match(html, /data-general-settings="desktop" class="flex flex-col gap-6 tall:gap-8 taller:gap-10"/);
    assert.equal(html.split('gap-3 tall:gap-4').length - 1, count);
    assert.equal(html.split('gap-4 tall:gap-5 taller:gap-6').length - 1, count);
    for (const anchor of [...fields.map(([,id])=>id),'presence-layout','follow-up-mode',...(hasPrivacy ? ['telemetry-opt-in'] : [])]) {
      const row = html.split('data-settings-anchor="' + anchor + '"')[1]?.split('>')[0];
      assert.ok(row, anchor);
      assert.doesNotMatch(row, /\bpy-/, anchor);
    }
    const mobile = renderToStaticMarkup(panel(true, {}, data));
    assert.doesNotMatch(mobile, /tall(er)?:gap-/);
    assert.match(mobile, /data-general-settings="mobile" class="flex flex-col gap-6 px-2 pt-2"/);
  }
});

test('LanguagePicker close control uses Button primitive with >=44px mobile touch target', async () => {
  const { Button } = await import('../dist/components-react/primitives/Button.js');
  const { Dialog, DialogContent, DialogDescription, DialogTitle } = await import('../dist/components-react/primitives/Dialog.js');
  for (const density of ['mobile', 'desktop']) {
    const driver = createHookDriver({}, { shallowComponents: [Button, Dialog, DialogContent, DialogDescription, DialogTitle] });
    const view = driver.mount(() =>
      React.createElement(LanguagePicker, {
        value: 'zh',
        onChange: () => {},
        ariaLabel: 'Language',
        density,
        dialogPortal: false,
      }),
    );
    const trigger = findAll(view.tree, (n) => n.type === 'button' && n.props['data-atom'] === 'select')[0];
    assert.ok(trigger, `${density} trigger missing`);
    trigger.props.onClick();
    const closeBtns = findAll(view.tree, (n) => n.type === Button && n.props['aria-label'] === t('titlebar.close'));
    assert.equal(closeBtns.length, 1, `${density} LanguagePicker close button must use primitives/Button`);
    assert.equal(closeBtns[0].props.density, density);
    assert.equal(closeBtns[0].props.variant, 'ghost');
    assert.equal(closeBtns[0].props.size, density === 'mobile' ? 'icon' : 'icon-sm');
    view.unmount();
  }
});
