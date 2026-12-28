import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '../dist/i18n/index.js';
import * as ui from '../dist/index.js';

const h = React.createElement;
const html = (type, props) => renderToStaticMarkup(h(type, props));
const gw = (id, status = 'connected') => ({
  id, name: 'Studio', url: 'https://example.test/?private=sentinel', enabled: true, status,
});
const a = gw('a');
const b = gw('b');
const switcher = (props) => html(ui.GatewaySwitcher, { gateways: [a, b], selectedGatewayId: 'b', onSelectGateway: assert.fail, ...props });
const guard = (props, children = 'allowed') => html(ui.GatewayScopeGuard, {
  gateways: [a, b], selectedGatewayId: 'b', onOpenGatewaySettings: assert.fail, ...props, children,
});
const call = (id, status, output) => ({ id, status, name: 'terminal', args: 'npm test', output });
const trace = (steps, density = 'desktop') => html(ui.ConversationTrace, {
  gatewayId: 'a', sessionId: 's', turnId: 't', steps, density,
});
setLocale('zh');

test('F1 two opt-in palettes use all slots with accessible labels', () => {
  const luminance = hex => {
    assert.match(hex, /^#[\da-f]{6}$/i);
    return hex.slice(1).match(/../g).map(c => parseInt(c,16)/255)
      .map(c => c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
      .reduce((v,c,i) => v+c*[0.2126,0.7152,0.0722][i],0);
  };
  assert.deepEqual(Object.keys(ui.FLUX_THEMES).sort(), ['dark','light']);
  for (const theme of Object.values(ui.FLUX_THEMES)) {
    for (const key of ui.SLOT_IDS) assert.ok(theme[key], key);
    for (const fg of ['--foreground','--muted-foreground','--secondary-foreground']) {
      for (const bg of ['--background','--card','--sidebar']) {
        const values = [fg,bg].map(k => luminance(theme[k]));
        assert.ok((Math.max(...values)+0.05)/(Math.min(...values)+0.05) >= 4.5, fg + bg);
      }
    }
  }
  assert.doesNotMatch(ui.FLUX_THEMES.light['--primary-hover'], /#0b6850/i);
  assert.notEqual(ui.FLUX_THEMES.dark['--card'], ui.FLUX_THEMES.light['--card']);
  assert.equal(ui.fluxMetrics('mobile')['--flux-hit'], '44px');
  assert.equal(ui.fluxMetrics('desktop')['--flux-hit'], '32px');
});

test('G1 deprecated GatewayScope and GatewayResources are retired in favor of GatewaySwitcher + GatewayScopeGuard', () => {
  assert.equal('GatewayScope' in ui, false);
  assert.equal('GatewayResources' in ui, false);
  assert.equal(typeof ui.GatewaySwitcher, 'function');
  assert.equal(typeof ui.GatewayScopeGuard, 'function');
});

test('G2 GatewaySwitcher hides on single valid gateway and respects strictSelection, segments, and mobile density', () => {
  assert.equal(switcher({ gateways: [] }), '');
  assert.equal(switcher({ gateways: [b], selectedGatewayId: 'b' }), '');
  for (const selectedGatewayId of [undefined, 'missing']) {
    const out = switcher({ gateways: [a], selectedGatewayId, strictSelection: true });
    assert.match(out, /data-atom="select"/);
    assert.doesNotMatch(out, /aria-haspopup="menu".*Studio/);
  }
  assert.match(switcher({ gateways: [{ ...a, name: '这是一个长中文网关名称' }, { ...b, name: '另一个长中文网关名' }], variant: 'segments' }), /data-atom="select"/);
  assert.match(switcher({ density: 'mobile' }), /min-h-11/);
  const choices = [{ ...a, name: 'Lab' }, { ...b, name: 'Work' }];
  assert.match(switcher({ gateways: choices, variant: 'segments' }), /data-segmented-value="b"/);
  assert.match(switcher({ gateways: [a, { ...b, name: 'Long gateway name' }], variant: 'segments' }), /data-atom="select"/);
  assert.match(switcher({ gateways: [a, b, gw('c')], variant: 'segments' }), /data-atom="select"/);
});

test('G3 GatewayScopeGuard blocks offline, connecting, auth_error, and disabled targets and mounts connected targets', () => {
  assert.match(guard({ gateways: [a, b], selectedGatewayId: 'b' }, 'allowed:b'), /allowed:b/);
  for (const status of ['connecting', 'offline', 'auth_error']) {
    const out = guard({ gateways: [a, gw('b', status)], selectedGatewayId: 'b' }, 'allowed:b');
    assert.match(out, /settings-gateway-offline-guard/);
    assert.doesNotMatch(out, /allowed:b/);
  }
  const disabledOut = guard({ gateways: [a, { ...b, enabled: false, status: 'disabled' }], selectedGatewayId: 'b' }, 'allowed:b');
  assert.match(disabledOut, /settings-gateway-disabled-guard/);
  assert.doesNotMatch(disabledOut, /allowed:b/);
});

test('C1 alternating steps preserve order and independently expose live thought and elapsed time', () => {
  assert.equal(trace([{id:'a',thought:' ',tools:[]}]), '');
  const out = trace([{id:'a',thought:'first',thoughtDurationMs:1200,tools:[call('a','running')]},
    {id:'b',thought:'next',thinking:true,tools:[]}], 'mobile');
  assert.match(out,/first.*npm test.*next/s);
  assert.match(out,/1.2s/);
  assert.match(out,/data-status="running"/);
  assert.doesNotMatch(out,/msg-thought-|msg-tools-/);
  assert.match(trace([{id:'x',thought:'ok',tools:[]}]), /ok/);
});

test('C2 single vs grouped tools, failure precedence, risk, no hidden raw payload', () => {
  const one = trace([{id:'a', tools:[call('1','completed')]}]);
  assert.doesNotMatch(one,/data-trace-group="true"/);
  assert.match(one,/暂无输出/);
  const tools = [
    {...call('1','completed','{"exit_code":2,"output":"bad command"}'),durationMs:250},
    call('2','running'),call('3','failed','failed call'),
    {...call('4','completed','sentinel'),args:'sentinel',riskInfo:{risk:'high',redacted:true,findings:['sentinel']}},
    {...call('5','completed','ok'),riskInfo:{risk:'low',findings:[]}},
  ];
  const out = trace([{id:'x',tools}]);
  assert.match(out,/data-trace-group="true"/);
  assert.match(out,/2 次失败/);
  assert.match(out,/1 个运行中/);
  assert.match(out,/bad command/);
  assert.match(out,/exit 2|退出码 2/);
  assert.match(out,/high/);
  assert.match(out,/failed call/);
  assert.doesNotMatch(out,/sentinel|exit_code/);
  assert.match(trace([{id:'x',tools:[call('1','completed','ok'),call('2','completed','done')]}]),/已完成/);
});
