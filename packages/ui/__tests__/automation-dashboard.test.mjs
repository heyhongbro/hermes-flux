import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILTIN_BLUEPRINTS } from '@hermes-flux/core';
import {
  AutomationDashboard,
  BlueprintCard,
  BlueprintLaunchDialog,
  CronJobCard,
  CronJobCreateDialog,
  CronJobDetailPanel,
  GroupedLeftRail,
  MobileAutomationScreen,
  MobileBotHubScreen,
  MobileHomeScreen,
  formatCompactTimestamp,
  formatRelativeFireLabel,
  formatScheduleHuman,
  reduceMobileBackAction,
  resolveBlueprintOptionLabel,
  resolveBlueprintSlotText,
  resolveBlueprintText,
  setLocale,
} from '../dist/index.js';
import { buildMobileHomeModel } from '../dist/components-react/mobile/mobileShellModel.js';
import { buildGroupedLeftRailModel } from '../dist/components-react/groupedLeftRailModel.js';

function makeSampleJob(overrides = {}) {
  return {
    jobId: 'job-1',
    name: 'Morning Brief',
    profile: 'default',
    schedule: '0 8 * * 1-5',
    promptPreview: 'Compile daily morning brief',
    promptFull: 'Compile daily morning brief with GitHub PRs and alerts',
    enabled: true,
    status: 'active',
    skill: 'morning-brief',
    skills: ['morning-brief'],
    model: 'claude-sonnet-4',
    provider: 'anthropic',
    deliver: 'origin',
    repeat: null,
    continuity: true,
    workdir: '/workspace',
    nextRunAt: '2026-12-09T08:00:00Z',
    lastRunAt: '2026-12-08T08:00:00Z',
    lastStatus: 'ok',
    lastError: null,
    lastFireError: null,
    lastDeliveryError: null,
    pausedAt: null,
    pausedReason: null,
    noAgent: false,
    attachToSession: false,
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    isOpen: true,
    activeTab: 'jobs',
    gatewayConnected: true,
    profileFilter: 'all',
    profiles: [
      { id: 'default', displayName: 'Default Bot', isDefault: true },
      { id: 'ops', displayName: 'Ops Bot' },
    ],
    jobsState: {
      status: 'ready',
      data: [
        makeSampleJob(),
        makeSampleJob({
          jobId: 'job-2',
          name: 'Broken Watcher',
          profile: 'ops',
          schedule: 'every 15m',
          status: 'error',
          lastError: 'HTTP 502 Bad Gateway',
        }),
        makeSampleJob({
          jobId: 'job-3',
          name: 'Paused Audit',
          enabled: false,
          status: 'paused',
          schedule: '0 2 * * *',
        }),
      ],
    },
    blueprintsState: {
      status: 'ready',
      data: BUILTIN_BLUEPRINTS,
    },
    runStatesByJobId: {
      'job-1': {
        jobId: 'job-1',
        phase: 'running',
        requestId: 'req-1',
        sessionId: 'sess-1',
        admissionId: 'adm-1',
        startedAtMs: 1000,
        updatedAtMs: 2000,
      },
    },
    pendingJobIds: [],
    gatewayRunning: true,
    ...overrides,
  };
}

function makeActions(overrides = {}) {
  return {
    onClose: () => {},
    onOpenGatewaySettings: () => {},
    onRefresh: () => {},
    onCreateJob: async () => ({ ok: true }),
    onTogglePauseJob: async () => ({ ok: true }),
    onDeleteJob: async () => ({ ok: true }),
    onRunJobNow: async () => ({ ok: true }),
    onCancelJobRun: async () => ({ ok: true }),
    onPrefillChatCommand: () => {},
    onCopyText: async () => true,
    onNotify: () => {},
    ...overrides,
  };
}

test('scheduleLabels format human schedules, UTC timestamps, relative deltas, and blueprint texts', () => {
  setLocale('zh-CN');
  assert.equal(formatScheduleHuman('0 8 * * 1-5'), '工作日 08:00');
  assert.equal(formatScheduleHuman('0 9 * * *'), '每天 09:00');
  assert.equal(formatScheduleHuman('0 * * * *'), '每小时第 00 分');
  assert.equal(formatScheduleHuman('0 9 * * 1'), '每周一 09:00');
  assert.equal(formatScheduleHuman('0 0 1 * *'), '每月 1 日 00:00');
  assert.equal(formatScheduleHuman('every 15m'), '每 15 分钟');
  assert.equal(formatScheduleHuman('every 2h'), '每 2 小时');
  assert.equal(formatScheduleHuman('every 3d'), '每 3 天');
  assert.equal(formatScheduleHuman('0 9,18 * * 1-5'), '自定义表达式');

  assert.equal(formatCompactTimestamp(Date.UTC(2026, 11, 8, 9, 5, 0), { utc: true }), '12-08 09:05');
  assert.match(formatCompactTimestamp(Date.UTC(2026, 11, 8, 9, 5, 0)), /^\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(formatCompactTimestamp(null, { utc: true }), '—');

  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  assert.equal(formatRelativeFireLabel(null, now), '');
  assert.equal(formatRelativeFireLabel(now + 10_000, now), '即将触发');
  assert.equal(formatRelativeFireLabel(now - 5 * 60_000, now), '5 分钟前');
  assert.equal(formatRelativeFireLabel(now + 15 * 60_000, now), '15 分钟后');
  assert.equal(formatRelativeFireLabel(now - 2 * 3_600_000, now), '2 小时前');
  assert.equal(formatRelativeFireLabel(now + 2 * 3_600_000, now), '2 小时后');
  assert.equal(formatRelativeFireLabel(now - 48 * 3_600_000, now), '2 天前');
  assert.equal(formatRelativeFireLabel(now + 48 * 3_600_000, now), '2 天后');
  assert.equal(typeof formatRelativeFireLabel(Date.now() + 120_000), 'string');

  const brief = BUILTIN_BLUEPRINTS.find((b) => b.slug === 'morning-brief');
  assert.ok(brief);
  const bpText = resolveBlueprintText(brief);
  assert.equal(bpText.title, '每日晨报汇总');
  const slotText = resolveBlueprintSlotText(brief.slots[0]);
  assert.equal(slotText.label, '关注领域');
  const optLabel = resolveBlueprintOptionLabel(brief.slots[1].options[0]);
  assert.equal(optLabel, '精简要点');

  // Inline / fallback blueprint text resolution
  const inlineBp = resolveBlueprintText({
    slug: 'custom-inline',
    category: 'custom',
    origin: 'gateway',
    title: 'Custom Title',
    titleKey: 'missing.key',
    description: 'Desc',
    defaultSchedule: '0 * * * *',
    promptTemplate: 'Hi',
    slots: [],
  });
  assert.equal(inlineBp.title, 'Custom Title');
  assert.equal(inlineBp.description, 'Desc');
  assert.equal(resolveBlueprintSlotText({ key: 'k', type: 'text' }).label, 'k');
  assert.equal(resolveBlueprintOptionLabel({ value: 'v1' }), 'v1');
});

test('AutomationDashboard renders jobs, blueprints, empty/error/offline states, and closed null state', () => {
  setLocale('zh-CN');
  assert.equal(
    renderToStaticMarkup(
      React.createElement(AutomationDashboard, {
        snapshot: makeSnapshot({ isOpen: false }),
        actions: makeActions(),
      }),
    ),
    '',
  );

  const jobsMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot(),
      actions: makeActions(),
    }),
  );
  assert.match(jobsMarkup, /data-testid="automation-dashboard"/);
  assert.match(jobsMarkup, /data-testid="cron-job-card-job-1"/);
  assert.match(jobsMarkup, /Morning Brief/);
  assert.match(jobsMarkup, /Broken Watcher/);
  assert.match(jobsMarkup, /HTTP 502 Bad Gateway/);

  const bpMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({ activeTab: 'blueprints' }),
      actions: makeActions(),
    }),
  );
  assert.match(bpMarkup, /data-testid="blueprint-card-morning-brief"/);
  assert.match(bpMarkup, /data-testid="blueprint-card-web-monitor"/);

  const offlineErrorMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({
        gatewayConnected: false,
        jobsState: { status: 'error', message: 'RPC timeout' },
      }),
      actions: makeActions(),
    }),
  );
  assert.match(offlineErrorMarkup, /前往连接网关/);
  assert.match(offlineErrorMarkup, /RPC timeout/);

  const emptyMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({
        gatewayRunning: false,
        jobsState: { status: 'ready', data: [] },
      }),
      actions: makeActions(),
    }),
  );
  assert.match(emptyMarkup, /暂无定时任务/);
  assert.match(emptyMarkup, /浏览蓝图目录/);

  const loadingAndSearchMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({
        jobsState: { status: 'loading' },
        blueprintsState: { status: 'loading' },
      }),
      actions: makeActions({ onSelectProfileFilter: () => {}, onSelectTab: () => {} }),
    }),
  );
  assert.match(loadingAndSearchMarkup, /data-testid="automation-dashboard"/);

  const searchEmptyMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({
        profileFilter: 'nonexistent',
        activeTab: 'blueprints',
        blueprintsState: { status: 'ready', data: [], warning: 'Fallback active' },
      }),
      actions: makeActions(),
    }),
  );
  assert.match(searchEmptyMarkup, /未找到匹配的蓝图模板/);
  const jobsSearchEmptyMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({
        profileFilter: 'nonexistent',
        activeTab: 'jobs',
      }),
      actions: makeActions(),
    }),
  );
  assert.match(jobsSearchEmptyMarkup, /未找到匹配的定时任务/);
});

test('CronJobCard, CronJobDetailPanel, CronJobCreateDialog, BlueprintCard, and BlueprintLaunchDialog render cleanly', () => {
  setLocale('zh-CN');
  const job = makeSampleJob({ status: 'error', lastError: 'Timeout error', pausedReason: 'Manual' });
  const cardHtml = renderToStaticMarkup(
    React.createElement(CronJobCard, {
      job,
      selected: true,
      onSelect: () => {},
      onTogglePause: () => {},
      onRunNow: () => {},
    }),
  );
  assert.match(cardHtml, /data-selected="true"/);
  assert.match(cardHtml, /Timeout error/);

  const detailHtml = renderToStaticMarkup(
    React.createElement(CronJobDetailPanel, {
      job,
      runState: {
        jobId: job.jobId,
        phase: 'running',
        requestId: 'r1',
        sessionId: 's1',
        admissionId: 'a1',
        startedAtMs: 1,
        updatedAtMs: 2,
      },
      onClose: () => {},
      onTogglePause: async () => ({ ok: true }),
      onDelete: async () => ({ ok: true }),
      onRunNow: async () => ({ ok: true }),
      onCancelRun: async () => ({ ok: true }),
      onCopyText: async () => true,
      onNotify: () => {},
    }),
  );
  assert.match(detailHtml, /data-testid="cron-detail-panel-job-1"/);
  assert.match(detailHtml, /取消执行/);
  assert.match(detailHtml, /Compile daily morning brief/);

  const createHtml = renderToStaticMarkup(
    React.createElement(CronJobCreateDialog, {
      open: true,
      profiles: [{ id: 'default', displayName: 'Default' }],
      onCancel: () => {},
      onSubmit: async () => ({ ok: true }),
      onNotify: () => {},
    }),
  );
  assert.match(createHtml, /data-testid="cron-create-name"/);
  assert.match(createHtml, /data-testid="cron-preset-weekdays_morning"/);

  const bp = BUILTIN_BLUEPRINTS[0];
  const bpCardHtml = renderToStaticMarkup(
    React.createElement(BlueprintCard, {
      blueprint: bp,
      onLaunch: () => {},
    }),
  );
  assert.match(bpCardHtml, /data-testid="blueprint-launch-btn-morning-brief"/);

  const launchHtml = renderToStaticMarkup(
    React.createElement(BlueprintLaunchDialog, {
      open: true,
      blueprint: bp,
      profiles: [{ id: 'default', displayName: 'Default' }],
      onCancel: () => {},
      onCreateJob: async () => ({ ok: true }),
      onPrefillChat: () => {},
      onNotify: () => {},
    }),
  );
  assert.match(launchHtml, /编译后提示词预览/);
  assert.match(launchHtml, /data-testid="bp-launch-prefill-btn"/);
  assert.match(launchHtml, /data-testid="bp-launch-submit-btn"/);

  assert.equal(
    renderToStaticMarkup(
      React.createElement(CronJobCreateDialog, {
        open: false,
        profiles: [],
        onCancel: () => {},
        onSubmit: async () => ({ ok: true }),
        onNotify: () => {},
      }),
    ),
    '',
  );
  assert.equal(
    renderToStaticMarkup(
      React.createElement(BlueprintLaunchDialog, {
        open: false,
        blueprint: bp,
        profiles: [],
        onCancel: () => {},
        onCreateJob: async () => ({ ok: true }),
        onPrefillChat: () => {},
        onNotify: () => {},
      }),
    ),
    '',
  );

  // Additional card & detail states (busy, neverRun, repeat, completed, queued, failed, cancelled)
  const completedCardHtml = renderToStaticMarkup(
    React.createElement(CronJobCard, {
      job: makeSampleJob({ enabled: false, status: 'completed', lastRunAt: null, repeat: '2', schedule: '' }),
      selected: false,
      busy: true,
      onSelect: () => {},
      onTogglePause: () => {},
      onRunNow: () => {},
    }),
  );
  assert.match(completedCardHtml, /尚未执行/);
  assert.match(completedCardHtml, /剩余 2 次/);

  for (const phase of ['submitting', 'queued', 'completed', 'failed', 'cancelled']) {
    const dHtml = renderToStaticMarkup(
      React.createElement(CronJobDetailPanel, {
        job: makeSampleJob({ enabled: false, status: 'paused', repeat: '3', workdir: null }),
        busy: true,
        runState: { jobId: 'job-1', phase, requestId: 'r1', startedAtMs: 1, updatedAtMs: 2, message: 'note' },
        onClose: () => {},
        onTogglePause: async () => ({ ok: true }),
        onDelete: async () => ({ ok: true }),
        onRunNow: async () => ({ ok: true }),
        onCancelRun: async () => ({ ok: true }),
        onCopyText: async () => true,
        onNotify: () => {},
      }),
    );
    assert.match(dHtml, /data-testid="cron-detail-panel-job-1"/);
  }

  const minimalDetailHtml = renderToStaticMarkup(
    React.createElement(CronJobDetailPanel, {
      job: makeSampleJob({
        status: 'error',
        lastStatus: null,
        lastError: null,
        lastFireError: 'Fire fail',
        lastDeliveryError: null,
        deliver: null,
        model: null,
        repeat: null,
        continuity: false,
        nextRunAt: null,
        lastRunAt: null,
        pausedReason: null,
      }),
      onClose: () => {},
      onTogglePause: async () => ({ ok: true }),
      onDelete: async () => ({ ok: true }),
      onRunNow: async () => ({ ok: true }),
      onCopyText: async () => true,
      onNotify: () => {},
    }),
  );
  assert.match(minimalDetailHtml, /Fire fail/);

  const gwBpHtml = renderToStaticMarkup(
    React.createElement(BlueprintCard, {
      blueprint: {
        slug: 'gw-test',
        category: 'engineering',
        origin: 'gateway',
        title: 'GW Custom',
        description: 'Synced',
        defaultSchedule: '0 9 * * *',
        promptTemplate: 'Hi',
        slots: [],
        tags: ['gw'],
      },
      onLaunch: () => {},
    }),
  );
  assert.match(gwBpHtml, /网关/);
});

test('Desktop GroupedLeftRail, MobileHomeScreen, MobileBotHubScreen, MobileAutomationScreen and back stack expose automation entries', () => {
  setLocale('zh-CN');
  const groupedModel = buildGroupedLeftRailModel({
    profiles: [{ name: 'default', displayName: 'Default' }],
    groups: [],
    sessions: [],
    activeSessionId: '',
    activeFocus: { type: 'bot', botName: 'default' },
    profileName: 'default',
    searchQuery: '',
    collapsed: { bots: false, groups: false, sessions: false },
    profilesPhase: 'ready',
    sessionsPhase: 'ready',
  });
  const railHtml = renderToStaticMarkup(
    React.createElement(GroupedLeftRail, {
      groupedModel,
      collapsed: false,
      searchQuery: '',
      automationActive: true,
      automationActiveCount: 3,
      automationErrorCount: 1,
      onOpenAutomation: () => {},
      onSelectSession: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onOpenSessionMenu: () => {},
      onOpenBotMenu: () => {},
      onOpenGroupMenu: () => {},
      onSearchChange: () => {},
      onNewChat: () => {},
      onToggleSessions: () => {},
      onToggleGroups: () => {},
      onStartGroupRename: () => {},
      onConfirmGroupRename: () => {},
      onCancelGroupRename: () => {},
      onResizeStart: () => {},
    }),
  );
  assert.match(railHtml, /data-testid="rail-automation-entry"/);
  assert.match(railHtml, /定时与蓝图/);
  assert.match(railHtml, />3</);

  const homeModel = buildMobileHomeModel({
    activeSessionId: '',
    profiles: [{ name: 'default', displayName: 'Default' }],
    groups: [],
    sessions: [],
    profileName: 'default',
    searchQuery: '',
    collapsed: { bots: false, groups: false, sessions: false },
  });
  const settingsSnapshot = {
    isOpen: false,
    section: 'general',
    theme: 'obsidian-gold',
    locale: 'zh',
    fontPrefs: { uiFont: 'system', monoFont: 'jetbrains', sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    presenceLayout: 'stage',
    gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 10 },
    profiles: { status: 'ready', data: [{ name: 'default', displayName: 'Default' }] },
    providerViews: { status: 'ready', data: [] },
    botManagement: {
      status: { status: 'ready' },
      roster: [{ id: 'default', displayName: 'Default', model: 'gpt-4o', isDefault: true, hasDraft: false }],
      activeBotId: 'default',
      isBusy: false,
    },
    settingsMcp: { status: 'ready', data: [] },
    settingsSkills: { status: 'ready', data: [] },
    settingsBusy: false,
  };
  const noopSettingsActions = {
    onClose: () => {},
    onSelectSection: () => {},
    onThemeChange: () => {},
    onLocaleChange: () => {},
    onFontPrefsChange: () => {},
    onActivityVariantChange: () => {},
    onConversationWidthChange: () => {},
    onPresenceLayoutChange: () => {},
    onRefreshProfiles: () => {},
    onOpenAgent: () => {},
    onBotDraftChange: () => {},
    onSelectBotSettle: () => {},
    onSaveBotConfig: async () => ({ ok: true }),
    onResetBotDraft: () => {},
    onOpenBotWizard: () => {},
    onCloseBotWizard: () => {},
    onBotWizardDraftChange: () => {},
    onSubmitCreateBot: async () => ({ ok: true }),
    onRetryBotList: () => {},
    onDismissBotError: () => {},
    onDismissBotConfirm: () => {},
    onConfirmBotExit: () => {},
    onCancelBotExit: () => {},
    onRegisterBotDirtyGuard: () => {},
    onRefreshExtensions: () => {},
    onReloadSkills: async () => ({ ok: true }),
    onTestGateway: () => {},
    onConnectGateway: () => {},
    onDisconnectGateway: () => {},
    onScopeProfileChange: () => {},
    onReloadProviders: () => {},
    onProbeEndpoint: async () => ({ ok: true }),
    onSaveEndpoint: async () => ({ ok: true }),
    onDeleteEndpoint: async () => ({ ok: true }),
    onSwitchDefaultAndDisableProvider: async () => ({ ok: true }),
    onToggleProviderAgent: async () => ({ ok: true }),
    onActivateProvider: async () => ({ ok: true }),
    onStartLogin: async () => ({ ok: true }),
    onPollLogin: async () => ({ status: 'approved' }),
    onCancelLogin: async () => {},
    onLogoutProvider: async () => ({ ok: true }),
    onNotify: () => {},
    onCopy: async () => true,
  };

  const mobileAutoHtml = renderToStaticMarkup(
    React.createElement(MobileHomeScreen, {
      homeTab: 'automation',
      model: homeModel,
      allProfiles: [{ name: 'default', displayName: 'Default' }],
      groupAvatars: [],
      activeBotName: 'default',
      gatewayConnected: true,
      gatewayConnecting: false,
      searchOpen: false,
      settingsSnapshot,
      modelDetails: [],
      onSelectHomeTab: () => {},
      onSelectBotSubpage: () => {},
      onOpenSettings: () => {},
      onOpenSettingsGateway: () => {},
      onOpenSearch: () => {},
      onCloseSearch: () => {},
      onSearchChange: () => {},
      onOpenNewChat: () => {},
      onToggleSection: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenActionSheet: () => {},
      settingsActions: noopSettingsActions,
      automationSnapshot: makeSnapshot(),
      automationActions: makeActions(),
    }),
  );
  assert.match(mobileAutoHtml, /data-testid="mobile-tab-automation"/);
  assert.match(mobileAutoHtml, /data-testid="mobile-automation-create-trigger"/);
  assert.match(mobileAutoHtml, /data-testid="mobile-automation-screen"/);
  assert.match(mobileAutoHtml, /data-testid="mobile-cron-card-job-1"/);

  const mobileOverlayHtml = renderToStaticMarkup(
    React.createElement(MobileAutomationScreen, {
      snapshot: makeSnapshot(),
      actions: makeActions(),
      overlay: { kind: 'launch', blueprint: BUILTIN_BLUEPRINTS[0] },
      onChangeOverlay: () => {},
      onOpenSettingsGateway: () => {},
    }),
  );
  assert.match(mobileOverlayHtml, /data-testid="mobile-automation-overlay"/);
  assert.match(mobileOverlayHtml, /data-testid="bp-launch-submit-btn"/);

  for (const overlay of [
    { kind: 'create' },
    { kind: 'detail', job: makeSampleJob({ status: 'error', lastError: 'Err', pausedReason: 'Hold' }) },
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(MobileAutomationScreen, {
        snapshot: makeSnapshot({
          activeTab: 'blueprints',
          gatewayConnected: false,
          gatewayRunning: false,
          blueprintsState: { status: 'ready', data: BUILTIN_BLUEPRINTS, warning: 'Warn' },
        }),
        actions: makeActions(),
        overlay,
        onChangeOverlay: () => {},
        onOpenSettingsGateway: () => {},
      }),
    );
    assert.match(html, /data-testid="mobile-automation-overlay"/);
  }

  const mobileEmptyStates = [
    makeSnapshot({ jobsState: { status: 'loading' } }),
    makeSnapshot({ jobsState: { status: 'error', message: 'Load err' } }),
    makeSnapshot({ jobsState: { status: 'ready', data: [] } }),
    makeSnapshot({ activeTab: 'blueprints', blueprintsState: { status: 'loading' } }),
    makeSnapshot({ activeTab: 'blueprints', blueprintsState: { status: 'ready', data: [] } }),
  ];
  for (const snap of mobileEmptyStates) {
    const mHtml = renderToStaticMarkup(
      React.createElement(MobileAutomationScreen, {
        snapshot: snap,
        actions: makeActions(),
        onChangeOverlay: () => {},
        onOpenSettingsGateway: () => {},
      }),
    );
    assert.match(mHtml, /data-testid="mobile-automation-screen"/);
  }

  const groupedModelActiveSession = buildGroupedLeftRailModel({
    profiles: [{ name: 'default', displayName: 'Default' }],
    groups: [],
    sessions: [{ id: 's-act', title: 'Active Session', updatedAt: Date.now() }],
    activeSessionId: 's-act',
    activeFocus: { type: 'session', sessionId: 's-act' },
    profileName: 'default',
    searchQuery: '',
    collapsed: { bots: false, groups: false, sessions: false },
    profilesPhase: 'ready',
    sessionsPhase: 'ready',
  });
  const railActiveSessionHtml = renderToStaticMarkup(
    React.createElement(GroupedLeftRail, {
      groupedModel: groupedModelActiveSession,
      collapsed: false,
      searchQuery: '',
      automationActive: true,
      onOpenAutomation: () => {},
      onSelectSession: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onOpenSessionMenu: () => {},
      onOpenBotMenu: () => {},
      onOpenGroupMenu: () => {},
      onSearchChange: () => {},
      onNewChat: () => {},
      onToggleSessions: () => {},
      onToggleGroups: () => {},
      onStartGroupRename: () => {},
      onConfirmGroupRename: () => {},
      onCancelGroupRename: () => {},
      onResizeStart: () => {},
    }),
  );
  assert.match(railActiveSessionHtml, /Active Session/);

  const railInactiveHtml = renderToStaticMarkup(
    React.createElement(GroupedLeftRail, {
      groupedModel,
      collapsed: false,
      searchQuery: '',
      automationActive: false,
      onOpenAutomation: () => {},
      onSelectSession: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onOpenSessionMenu: () => {},
      onOpenBotMenu: () => {},
      onOpenGroupMenu: () => {},
      onSearchChange: () => {},
      onNewChat: () => {},
      onToggleSessions: () => {},
      onToggleGroups: () => {},
      onStartGroupRename: () => {},
      onConfirmGroupRename: () => {},
      onCancelGroupRename: () => {},
      onResizeStart: () => {},
    }),
  );
  assert.match(railInactiveHtml, /data-testid="rail-automation-entry"/);

  const mobileChatsHtml = renderToStaticMarkup(
    React.createElement(MobileHomeScreen, {
      homeTab: 'chats',
      model: homeModel,
      allProfiles: [{ name: 'default', displayName: 'Default' }],
      groupAvatars: [],
      activeBotName: 'default',
      gatewayConnected: true,
      gatewayConnecting: false,
      searchOpen: false,
      settingsSnapshot,
      modelDetails: [],
      onSelectHomeTab: () => {},
      onSelectBotSubpage: () => {},
      onOpenSettings: () => {},
      onOpenSettingsGateway: () => {},
      onOpenSearch: () => {},
      onCloseSearch: () => {},
      onSearchChange: () => {},
      onOpenNewChat: () => {},
      onToggleSection: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenActionSheet: () => {},
      settingsActions: noopSettingsActions,
    }),
  );
  assert.match(mobileChatsHtml, /data-testid="mobile-tab-automation"/);

  // Fallback MobileHomeScreen when automationSnapshot is omitted
  const mobileFallbackHtml = renderToStaticMarkup(
    React.createElement(MobileHomeScreen, {
      homeTab: 'automation',
      model: homeModel,
      allProfiles: [{ name: 'default', displayName: 'Default' }],
      groupAvatars: [],
      activeBotName: 'default',
      gatewayConnected: false,
      gatewayConnecting: false,
      searchOpen: false,
      settingsSnapshot,
      modelDetails: [],
      onSelectHomeTab: () => {},
      onSelectBotSubpage: () => {},
      onOpenSettings: () => {},
      onOpenSettingsGateway: () => {},
      onOpenSearch: () => {},
      onCloseSearch: () => {},
      onSearchChange: () => {},
      onOpenNewChat: () => {},
      onToggleSection: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenActionSheet: () => {},
      settingsActions: noopSettingsActions,
    }),
  );
  assert.match(mobileFallbackHtml, /data-testid="mobile-automation-screen"/);

  const botHubHtml = renderToStaticMarkup(
    React.createElement(MobileBotHubScreen, {
      allProfiles: [{ name: 'default', displayName: 'Default' }],
      activeBotName: 'default',
      gatewayConnected: true,
      settingsSnapshot,
      modelDetails: [],
      onSelectBotSubpage: () => {},
      onOpenBotChat: () => {},
      onOpenSettingsGateway: () => {},
      onOpenBotAutomation: () => {},
      botCronCount: 2,
      settingsActions: noopSettingsActions,
    }),
  );
  assert.match(botHubHtml, /data-testid="mobile-bot-row-automation"/);
  assert.match(botHubHtml, /2 个活跃任务/);

  assert.deepEqual(
    reduceMobileBackAction({
      activePane: 'home',
      homeTab: 'automation',
      automationOverlayOpen: true,
      hasActionSheet: false,
      hasModelSheet: false,
      hasSubagentSheet: false,
      newChatOpen: false,
      newChatStep: 'compose',
      searchOpen: false,
      settingsOpen: false,
      settingsSubpage: null,
      inspectorReaderOpen: false,
    }),
    { handled: true, effect: 'closeAutomationOverlay' },
  );
  assert.deepEqual(
    reduceMobileBackAction({
      activePane: 'home',
      homeTab: 'automation',
      automationOverlayOpen: false,
      hasActionSheet: false,
      hasModelSheet: false,
      hasSubagentSheet: false,
      newChatOpen: false,
      newChatStep: 'compose',
      searchOpen: false,
      settingsOpen: false,
      settingsSubpage: null,
      inspectorReaderOpen: false,
    }),
    { handled: true, effect: 'switchHomeTab', nextTab: 'chats' },
  );
});
