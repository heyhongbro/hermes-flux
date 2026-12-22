import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TurnGroup } from '../dist/components-react/conversation/index.js';
import { setLocale } from '../dist/i18n/index.js';

const row = (id, thought, extra) => ({ id, role: 'assistant', content: '', thought, ...extra });
const call = id => ({ id, name: 'execute_shell', args: '{"command":"pwd"}', output: 'ok', status: 'completed' });
const render = (messages, props) => renderToStaticMarkup(React.createElement(TurnGroup, {
  messages, mode: 'scratchpad', isLastTurn: true, isStreaming: false, ...props,
}));

test('desktop replies keep exactly one empty tool patch target without an extra trace row', () => {
  for (const thought of ['', 'Thinking']) {
    const messages = [row('reply', thought, { content: 'Answer', toolCalls: [] })];
    const html = render(messages);
    assert.equal((html.match(/id="msg-tools-reply"/g) ?? []).length, 1);
    assert.match(html, /<div class="conv-tools" id="msg-tools-reply"><\/div>/);
    assert.equal((html.match(/class="flux-turn-trace"/g) ?? []).length, thought ? 1 : 0);
    assert.doesNotMatch(render(messages, { readOnly: true }), /id="msg-tools-reply"/);
  }
});

for (const compactTrace of [false, true]) {
  const platform = compactTrace ? 'mobile' : 'desktop';
  test(platform + ' groups adjacent thoughts, with independent native disclosures and a separate tool package', () => {
    setLocale('zh-CN');
    const rows = ['a','b','c','d'].map(id => row(id, '**阶段** ' + id + '\n\n详情 ' + id, { thoughtDurationMs: 2150 }));
    const html = render([...rows, row('e', '', { toolCalls: [call('x'),call('y'),call('z')] }),
      row('f', '', { content: '回答' })], { compactTrace });
    assert.equal((html.match(/data-tool-id="thought-group:/g) ?? []).length, 1);
    const summary = html.match(/data-tool-id="thought-group:a"[^>]*><summary[\s\S]*?<\/summary>/)?.[0];
    assert.match(summary, /思考.*×4.*8\.6s.*阶段 d/);
    for (const { id } of rows) {
      assert.match(html, new RegExp('<details [^>]*data-tool-id="thought:' + id + '"'));
      assert.equal(html.split('id="msg-thought-' + id + '"').length, 2);
    }
    assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
    assert.match(html, /工具调用.*×3.*全部完成/);
    assert.ok(html.indexOf('全部完成') < html.indexOf('回答'));
  });

  test(platform + ' keeps a short heading separate from its body without dropping Markdown or long lines', () => {
    const long = 'unbroken'.repeat(24);
    const html = render([row('a', 'Connection time\n\n**Five seconds**'), row('b', long),
      row('c', '## Heading\n\nDescription')], { compactTrace });
    assert.equal(html.split('Connection time').length - 1, 1);
    assert.match(html, /<strong>Five seconds<\/strong>/);
    assert.ok(html.includes(long));
    assert.match(html, /<h2[^>]*>Heading<\/h2>/);
  });

  test(platform + ' reports failures even while another tool is running', () => {
    setLocale('zh-CN');
    const failed = { ...call('failed'), status: 'failed' };
    const running = { ...call('pending'), status: 'running' };
    const html = render([row('t', '', { toolCalls: [failed, running] })], { compactTrace });
    assert.match(html, /执行中 1\/2.*失败 1/);
    const settled = render([row('t', '', { toolCalls: [failed, call('done')] })], { compactTrace });
    assert.match(settled, /lucide-circle-alert/);
    assert.doesNotMatch(settled, /全部完成/);
  });

  test(platform + ' collapses interleaved history into one thought group and one package of 84 calls', () => {
    setLocale('zh-CN');
    const ids = Array.from({ length: 84 }, (_, index) => String(index));
    const history = ids.flatMap(id => {
      const step = row('step-' + id, '检查连接 ' + id);
      const toolCalls = [call('cmd-' + id)];
      return Number(id) % 2 === 0
        ? [{ ...step, toolCalls }]
        : [step, row('tool-' + id, '', { toolCalls })];
    });
    const html = render([...history, row('answer', '', { content: '检查完成' })], { compactTrace });
    assert.equal((html.match(/class="flux-turn-trace"/g) ?? []).length, 2);
    assert.match(html, /思考.*?×84.*?检查连接 83.*?工具调用.*?×84.*?全部完成.*?检查完成/s);
    assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
    for (const prefix of ['thought:step-', 'call:cmd-']) {
      const found = [...html.matchAll(new RegExp('data-tool-id="' + prefix + '(\\d+)"', 'g'))];
      assert.deepEqual(found.map(match => match[1]), ids);
    }
  });

  test(platform + ' respects reply and attachment boundaries, omits singleton counts and isolates live anchors', () => {
    setLocale('en-US');
    const messages = [row('a','a'), row('b','b',{toolCalls:[call('first')]}), row('c','c'),
      row('d','d',{content:'reply'}), row('e','e'), row('f','f',{attachments:[{id:'f',name:'file.txt'}]}),
      row('g','g'), row('live','')];
    const html = render(messages, {compactTrace,isStreaming:true});
    assert.deepEqual([...html.matchAll(/data-tool-id="thought-group:([^"]+)"/g)].map(m=>m[1]), ['a']);
    assert.match(html, /×4.*thought:d.*call:first.*reply.*thought:e.*thought:f.*thought:g/s);
    assert.doesNotMatch(html,/×1|NaNs/);
    for (const key of ['content','tools','thought']) assert.equal(html.split('id="msg-' + key + '-live"').length, 2);
    const readOnly = render(messages.slice(0, 3), { compactTrace, readOnly:true });
    assert.doesNotMatch(readOnly,/id="msg-(thought|tools)-/);
    assert.match(readOnly,/×3/);
  });
}
