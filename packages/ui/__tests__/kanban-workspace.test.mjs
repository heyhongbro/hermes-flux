import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ConversationMessageFooter,
  InspectorVerticalRail,
  KanbanOrchestrationModal,
  KanbanTaskDetailView,
  KanbanWorkspace,
  reduceMobileBackAction,
  setLocale,
} from '../dist/index.js';

function baseSnapshot(overrides = {}) {
  return {
    isOpen: true,
    isFullscreen: false,
    viewMode: 'tasks',
    bucket: 'active',
    gatewayFilter: 'all',
    selectedBoardKey: 'gw-1::default',
    selectedTaskKey: null,
    gatewayConnected: true,
    gateways: [
      { id: 'gw-1', name: 'MacBook', url: 'http://127.0.0.1:8080', enabled: true, status: 'connected' },
    ],
    boards: [{ gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true }],
    tasksState: {
      status: 'ready',
      data: [
        {
          id: 't1',
          gatewayId: 'gw-1',
          boardSlug: 'default',
          boardName: 'Default',
          title: 'Fix settings latency',
          status: 'running',
          rawStatus: 'in_progress',
          assignee: 'coder',
          commentCount: 0,
          progress: { done: 2, total: 3 },
        },
        {
          id: 't2',
          gatewayId: 'gw-1',
          boardSlug: 'default',
          boardName: 'Default',
          title: 'Review release notes',
          status: 'review',
          rawStatus: 'in_review',
          assignee: 'reviewer',
          commentCount: 1,
          progress: null,
        },
      ],
    },
    detailState: { status: 'idle' },
    logState: { status: 'idle' },
    pendingTaskKeys: [],
    pluginUnavailableGatewayIds: [],
    profiles: [{ id: 'coder', displayName: 'Coder' }],
    ...overrides,
  };
}

const noopActions = {
  onClose: () => {},
  onToggleFullscreen: () => {},
  onSelectViewMode: () => {},
  onSelectBucket: () => {},
  onSelectGatewayFilter: () => {},
  onSelectBoard: () => {},
  onSelectTask: () => {},
  onLoadLog: () => {},
  onRefresh: () => {},
  onCreateTask: async () => ({ ok: true }),
  onApproveTask: async () => ({ ok: true }),
  onRequestChanges: async () => ({ ok: true }),
  onRetryBlockedTask: async () => ({ ok: true }),
  onStartTask: async () => ({ ok: true }),
  onArchiveTask: async () => ({ ok: true }),
  onAddComment: async () => ({ ok: true }),
  onOpenGatewaySettings: () => {},
  onNotify: () => {},
};

test('InspectorVerticalRail renders Kanban tab as peer on right rail with attention badge', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(InspectorVerticalRail, {
      activeTab: 'kanban',
      collapsed: false,
      podMode: 'files',
      kanbanAttentionCount: 2,
      kanbanHasBlocked: true,
    }),
  );
  assert.ok(html.includes('data-tab="kanban"'));
  assert.ok(html.includes('desktop-kanban-rail-btn'));
  assert.ok(html.includes('desktop-kanban-badge'));
  assert.ok(html.includes('is-danger'));
});

test('KanbanWorkspace hides device meta in single-gateway mode and shows it in multi-gateway mode', () => {
  setLocale('zh-CN');
  const singleHtml = renderToStaticMarkup(
    React.createElement(KanbanWorkspace, { snapshot: baseSnapshot(), actions: noopActions }),
  );
  assert.ok(singleHtml.includes('Fix settings latency'));
  assert.ok(!singleHtml.includes('MacBook'));

  const multiHtml = renderToStaticMarkup(
    React.createElement(KanbanWorkspace, {
      snapshot: baseSnapshot({
        gateways: [
          { id: 'gw-1', name: 'MacBook', url: 'http://127.0.0.1:8080', enabled: true, status: 'connected' },
          { id: 'gw-2', name: 'HomeServer', url: 'http://home.local:8080', enabled: true, status: 'offline' },
        ],
      }),
      actions: noopActions,
    }),
  );
  assert.ok(multiHtml.includes('MacBook'));
  assert.ok(multiHtml.includes('HomeServer'));
});

test('reduceMobileBackAction closes kanban overlay first, then returns to chats', () => {
  const step1 = reduceMobileBackAction({
    activePane: 'home',
    homeTab: 'kanban',
    kanbanOverlayOpen: true,
    hasActionSheet: false,
    hasModelSheet: false,
    hasSubagentSheet: false,
    newChatOpen: false,
    newChatStep: 'compose',
    searchOpen: false,
    settingsOpen: false,
    settingsSubpage: null,
    inspectorReaderOpen: false,
  });
  assert.deepEqual(step1, { handled: true, effect: 'closeKanbanOverlay' });

  const step2 = reduceMobileBackAction({
    activePane: 'home',
    homeTab: 'kanban',
    kanbanOverlayOpen: false,
    hasActionSheet: false,
    hasModelSheet: false,
    hasSubagentSheet: false,
    newChatOpen: false,
    newChatStep: 'compose',
    searchOpen: false,
    settingsOpen: false,
    settingsSubpage: null,
    inspectorReaderOpen: false,
  });
  assert.deepEqual(step2, { handled: true, effect: 'switchHomeTab', nextTab: 'chats' });
});

test('KanbanWorkspace collapses child tasks under parent in active view and surfaces review child with breadcrumb in todo view', () => {
  setLocale('zh-CN');
  const tasks = [
    {
      id: 'p1',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Launch v2 goal',
      status: 'running',
      rawStatus: 'running',
      assignee: 'lead',
      childIds: ['c1'],
      commentCount: 0,
      progress: null,
    },
    {
      id: 'c1',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Verify child task',
      status: 'review',
      rawStatus: 'review',
      assignee: 'coder',
      parentIds: ['p1'],
      commentCount: 0,
      progress: null,
    },
  ];
  const activeHtml = renderToStaticMarkup(
    React.createElement(KanbanWorkspace, {
      snapshot: baseSnapshot({ bucket: 'active', tasksState: { status: 'ready', data: tasks } }),
      actions: noopActions,
    }),
  );
  assert.ok(activeHtml.includes('Launch v2 goal'));
  assert.ok(activeHtml.includes('kanban-card-children'));

  const todoHtml = renderToStaticMarkup(
    React.createElement(KanbanWorkspace, {
      snapshot: baseSnapshot({ bucket: 'todo', tasksState: { status: 'ready', data: tasks } }),
      actions: noopActions,
    }),
  );
  assert.ok(todoHtml.includes('Verify child task'));
  assert.ok(todoHtml.includes('kanban-card-parent-breadcrumb'));
  assert.ok(todoHtml.includes('Launch v2 goal'));
});

test('KanbanTaskDetailView renders top Live Execution Card with steer and abort for running task', () => {
  setLocale('zh-CN');
  const runningTask = {
    id: 'r1',
    gatewayId: 'gw-1',
    boardSlug: 'default',
    boardName: 'Default',
    title: 'Running pipeline',
    status: 'running',
    rawStatus: 'running',
    assignee: 'coder',
    startedAt: Date.now() - 12_000,
    updatedAt: Date.now() - 5_000,
    commentCount: 1,
    progress: null,
  };
  const html = renderToStaticMarkup(
    React.createElement(KanbanTaskDetailView, {
      task: runningTask,
      detailState: {
        status: 'ready',
        data: {
          task: runningTask,
          comments: [{ id: '1', author: 'you', body: 'Keep tests fast', createdAt: Date.now() }],
          runs: [],
          children: [],
          parents: [{ id: 'p1', title: 'Parent goal', status: 'running' }],
          attachments: [],
          childResults: [],
          events: [],
        },
      },
      logState: { status: 'ready', data: { exists: true, sizeBytes: 12, content: 'running step 1', truncated: false } },
      density: 'desktop',
      feedbackMode: false,
      feedbackDraft: '',
      onChangeFeedbackMode: () => {},
      onChangeFeedbackDraft: () => {},
      actions: { ...noopActions, onAbortTask: async () => ({ ok: true }), onContinueInChat: () => {} },
    }),
  );
  assert.ok(html.includes('kanban-live-execution-card'));
  assert.ok(html.includes('kanban-steer-input'));
  assert.ok(html.includes('kanban-abort-btn'));
  assert.ok(html.includes('kanban-detail-parent-breadcrumb'));
  assert.ok(html.includes('kanban-continue-in-chat-btn'));
  assert.ok(html.includes('running step 1'));
});

test('KanbanOrchestrationModal renders unsupported notice gracefully and MessageFooter exposes send-to-kanban on desktop and group mobile', () => {
  setLocale('zh-CN');
  const orchHtml = renderToStaticMarkup(
    React.createElement(KanbanOrchestrationModal, {
      open: true,
      mobile: false,
      gateways: [{ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:8080', enabled: true, status: 'connected' }],
      initialGatewayId: 'gw-1',
      profiles: [],
      capabilitiesByGateway: { 'gw-1': { orchestration: 'unsupported', decompose: 'unsupported' } },
      actions: noopActions,
      onOpenChange: () => {},
    }),
  );
  assert.ok(orchHtml.includes('kanban-orch-unsupported'));

  const desktopFooterHtml = renderToStaticMarkup(
    React.createElement(ConversationMessageFooter, {
      message: { id: 'm1', role: 'assistant', content: 'Actionable plan', timestamp: '10:00' },
      mode: 'scratchpad',
      role: 'assistant',
    }),
  );
  assert.ok(desktopFooterHtml.includes('data-action="send-to-kanban"'));

  const mobileGroupFooterHtml = renderToStaticMarkup(
    React.createElement(ConversationMessageFooter, {
      message: { id: 'm2', role: 'assistant', content: 'Group plan', timestamp: '10:01' },
      mode: 'group',
      role: 'assistant',
      compactActions: true,
    }),
  );
  assert.ok(mobileGroupFooterHtml.includes('msg-more-actions-btn'));
});
