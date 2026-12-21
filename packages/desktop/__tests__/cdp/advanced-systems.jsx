import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { resolveMentionRoute } from '../../../core/dist/session/agentRouter.js';
import { SubagentRow } from '../../../ui/dist/components-react/status/SubagentRow.js';
import { SubagentDetailView } from '../../../ui/dist/components-react/status/SubagentDetailView.js';
import { MobileSubagentSheet } from '../../../ui/dist/components-react/mobile/MobileSubagentSheet.js';
import { NewChatDialog } from '../../../ui/dist/components-react/NewChatDialog.js';
import { MobileMorphingComposer } from '../../../ui/dist/components-react/mobile/MobileMorphingComposer.js';
import { renderInspectorFileTreePane } from '../../../ui/dist/lib/inspectorViewHelpers.js';
import { renderSideAgentCapsule } from '../../../ui/dist/components/MiddlePod/MiddlePod.js';
import { MarkdownBlock } from '../../../ui/dist/components-react/conversation/MarkdownBlock.js';
import { setLocale, t } from '../../../ui/dist/i18n/index.js';

const profiles = [{ name: 'arch-wang', displayName: '架构老王' }, { name: 'fe-zhang', displayName: '张工' }];
const goal = 'CDP实时死锁分析任务';
const summary = '建议在写锁获取前增加超时断路器';
const nodes = [
  { name: 'packages', path: '/packages', isDirectory: true, children: ['core','ui','desktop'].map(name => ({
    name, path: '/packages/' + name, isDirectory: true, children: [],
  })) },
  { name: 'package.json', path: '/package.json', isDirectory: false },
];
window.resolveMentionRoute = resolveMentionRoute;
window.events = [];
function record(event) { window.events.push(event); }
const markdown = '```js\nconst count = 2;\n```';

function Scenario({ name }) {
  const [closed, close] = useState(false);
  const [done, finish] = useState(name === 'quote');
  const [lines, append] = useState(['start', 'call', 'output', 'finish']);
  const [messages, send] = useState(['会议种子背景备忘录', '锁顺序']);
  const [, refresh] = useState(0);
  window.switchLanguage = locale => { setLocale(locale); refresh(x => x + 1); };
  if (closed) return <div data-testid="closed">Closed</div>;
  const task = { goal, summary, subagentId: 'work-1', lifecycleStatus: done ? 'completed' : 'running', updatedAt: Date.now() };
  const snapshot = { selectedSubagent: task, subagents: [task], selectedTranscript: { status: 'degraded_tail' },
    selectedLogs: lines.map((text, seq) => ({ seq, text, kind: 'tool' })), selectedMessages: [] };
  switch (name) {
    case 'row':
      return <SubagentRow variant={done ? 'terminal' : 'active'} tone={done ? 'success' : 'running'}
        subagentId={task.subagentId} title={goal} subtitle="@arch-wang" statusLabel={task.lifecycleStatus}
        onInspect={() => record('inspect')} onInterrupt={() => { record('interrupt'); finish(true); }} />;
    case 'detail':
    case 'quote':
      return <SubagentDetailView snapshot={snapshot} actions={{
        onSteerSubagent: async (id, text) => { record([id, text]); append([...lines, text]); return true; },
        onQuoteToMain: text => record(text),
      }} />;
    case 'solo':
    case 'group':
      return <NewChatDialog snapshot={{ isOpen: true, initialMode: name, selectedProfile: 'arch-wang',
        gatewayConnected: true, profiles, projects: [] }} actions={{
        onClose: () => close(true), onSubmit: payload => { record(payload); close(true); },
      }} />;
    case 'composer':
      return <><ol>{messages.map((msg, i) => <li key={i}>{msg}</li>)}</ol>
        <MobileMorphingComposer placeholder="Message" selectedModel="unit" availableModels={[]} modelDetails={[]}
          attachments={[]} onSelectModel={() => {}} onSend={text => { record(text); send([...messages, text]); }} /></>;
    case 'tree':
      return <div dangerouslySetInnerHTML={{__html: renderInspectorFileTreePane({
        fileTreeState: {status: 'ready', nodes}, expandedPaths: ['/packages'], activeFilePath: '/package.json',
        filterQuery: '', workspaceRootName: '/opt/hermes-flux',
      })}} />;
    case 'btw':
      return <div dangerouslySetInnerHTML={{__html: renderSideAgentCapsule({
        kind: 'btw', id: 'advice', profile: 'arch-wang', question: '建议？', answer: summary, status: 'done',
      })}} />;
    case 'mobile':
      return <MobileSubagentSheet sheet={{ tools: [{ id: '1', name: 'delegate_task', status: 'running', args: JSON.stringify({ goal }) }] }}
        isStreaming onClose={() => close(true)} onInterruptTurn={() => record('stop')} />;
    case 'markdown':
      return <><span data-testid="locale">{t('common.copy')}</span><MarkdownBlock content={markdown} /></>;
    default: throw Error(name);
  }
}

const root = createRoot(document.getElementById('app'));
let index = 0;
window.showScenario = name => {
  window.events = [];
  setLocale('zh-CN');
  root.render(<Scenario key={++index} name={name} />);
};
