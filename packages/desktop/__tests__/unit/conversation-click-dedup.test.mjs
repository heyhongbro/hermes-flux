/**
 * 对话流文件/子代理点击通道去重单测 (TC-301 ~ TC-305)
 * (packages/desktop/__tests__/unit/conversation-click-dedup.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  TurnDeliverables,
  SubagentDetailView,
  handleMarkdownPreviewClick,
} from '@hermes-flux/ui';
import { createConversationStreamController } from '../../dist/renderer/events/conversationStreamController.mjs';

function makeDomNode(opts = {}) {
  const listeners = new Map();
  const node = {
    tagName: (opts.tagName || 'DIV').toUpperCase(),
    attrs: { ...(opts.attrs || {}) },
    dataset: { ...(opts.dataset || {}) },
    parentElement: null,
    onclick: null,
    _listeners: listeners,
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    matchesSelector(sel) {
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      return parts.some((p) => {
        if (p === '.tool-file-link') {
          return (this.attrs.class || '').split(/\s+/).includes('tool-file-link');
        }
        if (p === '.conv-inline-deliverable') {
          return (this.attrs.class || '').split(/\s+/).includes('conv-inline-deliverable');
        }
        if (p === '.conv-inline-deliverable[data-deliverable-card]') {
          const classes = (this.attrs.class || '').split(/\s+/);
          return classes.includes('conv-inline-deliverable') && this.getAttribute('data-deliverable-card') != null;
        }
        if (p === 'a[data-preview-file]') {
          return this.tagName === 'A' && this.getAttribute('data-preview-file') != null;
        }
        if (p === '[data-preview-file]') {
          return this.getAttribute('data-preview-file') != null;
        }
        if (p === '[data-preview-url]') {
          return this.getAttribute('data-preview-url') != null;
        }
        if (p === '[data-open-subagent]') {
          return this.getAttribute('data-open-subagent') != null || Boolean(this.dataset.openSubagent);
        }
        if (p === '[data-testid="turn-deliverable-file"]') {
          return this.getAttribute('data-testid') === 'turn-deliverable-file';
        }
        return false;
      });
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matchesSelector(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return node;
}

function makeClickEvent(target) {
  const ev = {
    target,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
  };
  return ev;
}

function dispatchClick(target, reactHandlers = [], streamEl = null) {
  const ev = makeClickEvent(target);
  if (typeof target.onclick === 'function') {
    target.onclick(ev);
  }
  for (const fn of reactHandlers) {
    if (!ev.propagationStopped) {
      fn(ev);
    }
  }
  if (streamEl && !ev.propagationStopped) {
    for (const fn of streamEl._listeners.get('click') || []) {
      fn(ev);
    }
  }
  return ev;
}

function createControllerHarness() {
  const openedFiles = [];
  const openedSubagents = [];
  const state = {
    activeSessionId: 's1',
    messages: [],
    profileName: 'default',
    activeFocus: { type: 'session', sessionId: 's1' },
    rollbackArmed: null,
  };
  const controller = createConversationStreamController({
    getState: () => state,
    render: () => {},
    safeCopyText: async () => true,
    setTimedDockNotice: () => {},
    isStreamingActiveForCurrentSession: () => false,
    t: (k) => k,
    getGatewayClient: () => null,
    getRpcCaller: () => null,
    getInteractiveService: () => null,
    selectSession: async () => {},
    scheduleSessionsRefresh: () => {},
    getSessionMessagesCache: () => new Map(),
    handleOpenFilePreview: async (p, u) => {
      openedFiles.push({ p, u });
    },
    onOpenSubagent: (id) => {
      openedSubagents.push(id);
    },
    syncPromptNavigatorFromScroll: () => {},
    loadOlderMessages: async () => {},
    relocateMessageWindowToIndex: () => true,
    syncScrollTopToWindow: () => {},
    slideMessageWindowForward: () => {},
    expandMessageWindow: () => true,
    settleInitialBottom: () => {},
    scrollStreamToBottom: () => {},
    scheduleStreamBottomInset: () => {},
    layoutSignature: () => 'sig',
    ensureLiveSessionId: async () => 'live-1',
    getMessageWindowStart: () => 0,
    getMessageWindowEnd: () => 0,
    isMessageWindowUserExpanded: () => false,
    setMessageWindowUserExpanded: () => {},
    getAverageRowHeightPx: () => 96,
    isInitialBottomSettling: () => false,
    setInitialBottomSettling: () => {},
    getStreamScrollCooldown: () => false,
    setStreamScrollCooldown: () => {},
    getLastStreamScrollTop: () => 0,
    setLastStreamScrollTop: () => {},
    getProgrammaticScrollTarget: () => null,
    setProgrammaticScrollTarget: () => {},
    getProgrammaticScrollIgnoreUntil: () => 0,
    getLayoutDriftUntil: () => 0,
    getReaderScrolledSessionId: () => '',
    setReaderScrolledSessionId: () => {},
    setSettledLayoutSignature: () => {},
    STICK_TO_BOTTOM_THRESHOLD_PX: 48,
    MESSAGE_WINDOW_CAPACITY: 120,
  });
  return { controller, openedFiles, openedSubagents };
}

test('点击通道收口: TurnDeliverables 属性保留、文档覆写移除、React 接管节点去重与 defaultPrevented 守卫 (TC-301 ~ TC-305)', () => {
  // TC-301: TurnDeliverables 渲染卡片仍保留 data-preview-file 属性
  const deliverableMarkup = renderToStaticMarkup(
    React.createElement(TurnDeliverables, {
      deliverables: [
        { id: 'd1', path: '/opt/data/out/report.html', kind: 'html', name: 'report.html' },
      ],
      onOpenFile: () => {},
    }),
  );
  assert.ok(
    deliverableMarkup.includes('data-preview-file="/opt/data/out/report.html"'),
    'TC-301: TurnDeliverables 卡片必须保留 data-preview-file 属性',
  );
  assert.ok(deliverableMarkup.includes('data-testid="turn-deliverable-file"'));

  const streamEl = makeDomNode({ tagName: 'DIV', attrs: { id: 'conversation-stream' } });
  const linkCard = makeDomNode({
    tagName: 'BUTTON',
    attrs: {
      class: 'conv-deliverable-file-card',
      'data-preview-file': '/opt/data/out/report.html',
      'data-testid': 'turn-deliverable-file',
    },
  });
  linkCard.parentElement = streamEl;

  const inlineCard = makeDomNode({
    tagName: 'BUTTON',
    attrs: {
      class: 'conv-inline-deliverable md-file-ref',
      'data-deliverable-card': 'true',
      'data-deliverable-kind': 'document',
      'data-preview-file': '/opt/data/out/notes.md',
    },
  });
  inlineCard.parentElement = streamEl;

  const mdLink = makeDomNode({
    tagName: 'A',
    attrs: {
      class: 'md-link md-link--file tool-file-link',
      'data-preview-file': '/opt/data/out/guide.md',
    },
  });
  mdLink.parentElement = streamEl;

  const subagentBtn = makeDomNode({
    tagName: 'BUTTON',
    attrs: { 'data-open-subagent': 'sa-1' },
    dataset: { openSubagent: 'sa-1' },
  });
  subagentBtn.parentElement = streamEl;

  const subagentFileLink = makeDomNode({
    tagName: 'A',
    attrs: {
      class: 'md-link md-link--file tool-file-link',
      'data-preview-file': '/opt/data/subagent/out.ts',
    },
  });

  const { controller, openedFiles, openedSubagents } = createControllerHarness();
  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === 'conversation-stream' ? streamEl : null),
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel.includes('data-preview-file')) return [linkCard, inlineCard, mdLink, subagentFileLink];
      if (sel.includes('data-open-subagent')) return [subagentBtn];
      return [];
    },
  };

  try {
    // 连续多次 bindDomEvents，不得给元素挂载 onclick 覆写
    controller.bindDomEvents();
    controller.bindDomEvents();
    controller.bindDomEvents();

    assert.equal(linkCard.onclick, null, '不得向 [data-preview-file] 挂全文档 onclick 覆写');
    assert.equal(mdLink.onclick, null, '不得向 .tool-file-link 挂全文档 onclick 覆写');
    assert.equal(subagentFileLink.onclick, null, '不得劫持 SubagentDetailView 内的 [data-preview-file]');
    assert.equal(subagentBtn.onclick, null, '不得向 [data-open-subagent] 挂全文档 onclick 覆写');

    // TC-302: markdown 产出 a[data-preview-file]（由 MarkdownBlock React onClick 处理，即使不调用 stopPropagation 也因 defaultPrevented 只开 1 次）
    const beforeMd = openedFiles.length;
    dispatchClick(
      mdLink,
      [
        (ev) =>
          handleMarkdownPreviewClick(ev, streamEl, {
            onOpenFile: (p) => openedFiles.push({ p, u: undefined }),
          }),
      ],
      streamEl,
    );
    assert.equal(openedFiles.length - beforeMd, 1, 'TC-302: a[data-preview-file] 点击只能打开 1 次');

    // TC-303: TurnDeliverables 卡片 & .conv-inline-deliverable 即使未 stopPropagation 也不得被 #conversation-stream 重复打开
    const beforeCard = openedFiles.length;
    dispatchClick(
      linkCard,
      [
        () => {
          openedFiles.push({ p: '/opt/data/out/report.html', u: undefined });
        },
      ],
      streamEl,
    );
    assert.equal(openedFiles.length - beforeCard, 1, 'TC-303a: TurnDeliverables 卡片点击只触发 1 次');

    const beforeInline = openedFiles.length;
    dispatchClick(
      inlineCard,
      [
        () => {
          openedFiles.push({ p: '/opt/data/out/notes.md', u: undefined });
        },
      ],
      streamEl,
    );
    assert.equal(openedFiles.length - beforeInline, 1, 'TC-303b: .conv-inline-deliverable 卡片点击只触发 1 次');

    // TC-304: SubagentDetailView 文件行点击只触发 1 次（验证 SubagentDetailView 渲染出可点容器且未被 document.onclick 覆写）
    const subDetailMarkup = renderToStaticMarkup(
      React.createElement(SubagentDetailView, {
        snapshot: {
          subagents: [
            {
              subagentId: 'sa-1',
              parentSessionId: 's1',
              lifecycleStatus: 'completed',
              goal: 'Check files',
              toolCount: 1,
              updatedAt: 1000,
              filesWritten: ['/opt/data/subagent/out.ts'],
            },
          ],
          selectedSubagent: {
            subagentId: 'sa-1',
            parentSessionId: 's1',
            lifecycleStatus: 'completed',
            goal: 'Check files',
            toolCount: 1,
            updatedAt: 1000,
            filesWritten: ['/opt/data/subagent/out.ts'],
          },
          selectedTranscript: { status: 'ready' },
          selectedMessages: [
            {
              id: 'sm-1',
              role: 'assistant',
              content: 'See `/opt/data/subagent/out.ts`',
              toolCalls: [
                {
                  id: 'tc-1',
                  name: 'write_file',
                  status: 'success',
                  args: JSON.stringify({ path: '/opt/data/subagent/out.ts' }),
                },
              ],
            },
          ],
          selectedLogs: [],
          isFullscreen: false,
          locale: 'zh',
        },
        actions: {
          onBackToStatus: () => {},
          onOpenSubagent: () => {},
          onToggleFullscreen: () => {},
          onClose: () => {},
          onOpenFilesAtPath: () => {},
          onSteerSubagent: async () => true,
          onInterruptSubagent: () => {},
          onCopyText: async () => true,
          onQuoteToMain: () => {},
        },
      }),
    );
    assert.ok(subDetailMarkup.includes('data-testid="subagent-stream-canvas"'));
    assert.equal(subagentFileLink.onclick, null, 'TC-304: SubagentDetailView 文件行不得挂 document onclick 覆写');

    // TC-305: 事件已 defaultPrevented 时委托入口直接 return，不打开文件也不打开子代理
    const beforePrevented = openedFiles.length;
    const beforeSub = openedSubagents.length;
    const preventedFileEv = makeClickEvent(mdLink);
    preventedFileEv.preventDefault();
    for (const fn of streamEl._listeners.get('click') || []) {
      fn(preventedFileEv);
    }
    const preventedSubEv = makeClickEvent(subagentBtn);
    preventedSubEv.preventDefault();
    for (const fn of streamEl._listeners.get('click') || []) {
      fn(preventedSubEv);
    }
    assert.equal(openedFiles.length, beforePrevented, 'TC-305a: defaultPrevented 文件点击不得重复打开');
    assert.equal(openedSubagents.length, beforeSub, 'TC-305b: defaultPrevented 子代理点击不得重复打开');

    // 委托路径正常点击（如 thought 块中的 a[data-preview-file] 未经 React 处理时）仍可打开 1 次
    const thoughtLink = makeDomNode({
      tagName: 'CODE',
      attrs: { class: 'tool-file-link', 'data-preview-file': '/opt/data/thought.ts' },
    });
    thoughtLink.parentElement = streamEl;
    const beforeThought = openedFiles.length;
    dispatchClick(thoughtLink, [], streamEl);
    assert.equal(openedFiles.length - beforeThought, 1);
    assert.equal(openedFiles.at(-1).p, '/opt/data/thought.ts');
  } finally {
    globalThis.document = prevDoc;
  }
});
