import { MobileBotOverview } from '../dist/components-react/mobile/MobileBotHubScreen.js';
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
import { Select } from '../dist/components-react/primitives/Select.js';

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

  const dockedMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot(),
      actions: makeActions({ onToggleFullscreen: () => {}, onSelectProfileFilter: () => {} }),
    }),
  );
  assert.match(dockedMarkup, /data-testid="automation-dashboard"/);
  assert.match(dockedMarkup, /data-layout-mode="docked"/);
  assert.match(dockedMarkup, /data-testid="automation-fullscreen-btn"/);
  assert.match(dockedMarkup, /data-testid="automation-profile-filter"/);
  const header = dockedMarkup.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0];
  assert.ok(header?.includes('role="tablist"'), 'docked tabs share the 40px title bar');
  assert.ok(header.includes('automation-schedule-summary'), 'running count and next fire remain available');
  const utility = dockedMarkup.split('</header>')[1].split('scrollbar-thin')[0];
  assert.ok(utility.includes('automation-search-input') && utility.includes('automation-profile-filter'));
  assert.equal(dockedMarkup.split('automation-search-input').length, 2);
  assert.match(dockedMarkup, /data-testid="cron-job-card-job-1"/);
  assert.match(dockedMarkup, /data-testid="cron-job-profile-pill"/);
  assert.match(dockedMarkup, /Morning Brief/);
  assert.match(dockedMarkup, /Broken Watcher/);
  assert.match(dockedMarkup, /HTTP 502 Bad Gateway/);

  const jobsMarkup = renderToStaticMarkup(
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({ isFullscreen: true }),
      actions: makeActions({ onToggleFullscreen: () => {}, onSelectProfileFilter: () => {} }),
    }),
  );
  assert.match(jobsMarkup, /data-layout-mode="fullscreen"/);
  assert.match(jobsMarkup, /data-testid="automation-fullscreen-btn"/);

  const scriptJobMarkup = renderToStaticMarkup(
    React.createElement(CronJobCard, {
      job: makeSampleJob({ noAgent: true, script: 'disk-check.py' }),
      profileOption: { id: 'default', displayName: 'Default Bot' },
      onSelect: () => {},
      onTogglePause: () => {},
      onRunNow: () => {},
    }),
  );
  assert.match(scriptJobMarkup, /data-testid="cron-mode-script-only"/);
  assert.match(scriptJobMarkup, /纯脚本 · 0 Token/);

  const scriptAgentMarkup = renderToStaticMarkup(
    React.createElement(CronJobCard, {
      job: makeSampleJob({ noAgent: false, script: 'fetch.py' }),
      onSelect: () => {},
      onTogglePause: () => {},
      onRunNow: () => {},
    }),
  );
  assert.match(scriptAgentMarkup, /data-testid="cron-mode-script-agent"/);
  assert.match(scriptAgentMarkup, /脚本 \+ AI/);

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

  for (const variant of ['mobile', 'desktop']) {
    const panel = renderToStaticMarkup(React.createElement(CronJobDetailPanel, { job, variant }));
    const editIcon = panel.match(/data-testid="cron-detail-edit-btn"[^>]*><svg\b[^>]*>/)?.[0] ?? '';
    const size = variant === 'mobile' ? 12 : 13;
    assert.ok(editIcon.includes('width="' + size + '"') && editIcon.includes('height="' + size + '"'), variant);
  }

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
  assert.match(completedCardHtml, /已暂停/);
  assert.match(completedCardHtml, /自定义表达式/);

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

test('Desktop InspectionPod right-rail, MobileHomeScreen ❖ hub menu, MobileBotHubScreen, MobileAutomationScreen and back stack', () => {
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
  assert.equal(railHtml.includes('rail-automation-entry'), false);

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
  assert.match(mobileAutoHtml, /data-testid="mobile-automation-back-btn"/);
  assert.match(mobileAutoHtml, /data-testid="mobile-automation-create-trigger"/);
  assert.match(mobileAutoHtml, /data-testid="mobile-automation-screen"/);
  assert.match(mobileAutoHtml, /data-testid="mobile-cron-card-job-1"/);
  assert.match(mobileAutoHtml, /data-testid="mobile-cron-profile-pill"/);
  assert.equal(/mobile-home-tab-switcher|mobile-tab-automation/.test(mobileAutoHtml), false);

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
  for (const id of ['bp-launch-submit-btn', 'bp-launch-cancel-btn', 'bp-launch-prefill-btn', 'bp-launch-preview-btn']) {
    const tag = mobileOverlayHtml.match(new RegExp('<button[^>]*data-testid="' + id + '"[^>]*>'))?.[0] ?? '';
    assert.match(tag, /data-density="mobile"/, id);
    if (id === 'bp-launch-prefill-btn' || id === 'bp-launch-preview-btn') {
      assert.match(tag, /\btext-aux\b/, id);
      assert.match(tag, /after:-inset-y-2/, id);
    } else {
      assert.match(tag, /\btext-action\b/, id);
      assert.match(tag, /\bmin-h-8\b/, id);
      assert.match(tag, /after:-inset-y-2/, id);
    }
  }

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
    if (overlay.kind === 'create') {
      assert.match(html, /<button[^>]*text-action[^>]*data-density="mobile"[^>]*data-testid="cron-create-submit-btn"/);
    }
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
  assert.equal(railActiveSessionHtml.includes('rail-automation-entry'), false);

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
  assert.match(mobileChatsHtml, /data-testid="mobile-hub-menu-trigger"/);
  assert.equal(/mobile-home-tab-switcher|mobile-tab-automation/.test(mobileChatsHtml), false);

  const mobileHubPopoverHtml = renderToStaticMarkup(
    React.createElement(MobileHomeScreen, {
      homeTab: 'chats',
      hubMenuOpen: true,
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
  assert.match(mobileHubPopoverHtml, /data-testid="mobile-hub-menu-popover"/);
  assert.match(mobileHubPopoverHtml, /data-testid="mobile-hub-menu-bots"/);
  assert.match(mobileHubPopoverHtml, /data-testid="mobile-hub-menu-automation"/);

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
    React.createElement(MobileBotOverview, { current: {displayName:'default',model:'',id:'default'},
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
  assert.match(botHubHtml, /2 项/);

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
  assert.deepEqual(
    reduceMobileBackAction({
      activePane: 'home',
      homeTab: 'chats',
      hubMenuOpen: true,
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
    { handled: true, effect: 'closeHubMenu' },
  );

  // Script & monitorScript branches on MobileAutomationScreen and CronJobDetailPanel
  const monitorHtml = renderToStaticMarkup(
    React.createElement(MobileAutomationScreen, {
      snapshot: makeSnapshot({
        jobsState: {
          status: 'ready',
          data: [
            makeSampleJob({ jobId: 'mon-1', noAgent: true, monitorScript: 'mon.py' }),
            makeSampleJob({ jobId: 'mon-2', noAgent: false, monitorScript: 'mon_agent.py' }),
          ],
        },
      }),
      actions: makeActions({ onSelectProfileFilter: () => {} }),
      overlay: null,
      onChangeOverlay: () => {},
      onOpenSettingsGateway: () => {},
    }),
  );
  assert.match(monitorHtml, /纯脚本 · 0 Token/);
  assert.match(monitorHtml, /脚本 \+ AI/);
  assert.match(monitorHtml, /data-testid="mobile-auto-filter-btn"/);
  assert.match(monitorHtml, /data-flux-island=""/);

  const detailScriptHtml = renderToStaticMarkup(
    React.createElement(CronJobDetailPanel, {
      job: makeSampleJob({ noAgent: true, script: 'watch.py' }),
      profileOption: { id: 'default', displayName: 'Default Bot' },
      onClose: () => {},
      onTogglePause: async () => ({ ok: true }),
      onDelete: async () => ({ ok: true }),
      onRunNow: async () => ({ ok: true }),
      onCopyText: async () => true,
      onNotify: () => {},
    }),
  );
  assert.match(detailScriptHtml, /watch\.py/);
  assert.match(detailScriptHtml, /纯脚本 · 0 Token/);
});

test('Interactive AutomationDashboard docked/fullscreen transitions and MobileHomeScreen ❖ hub menu clicks', async () => {
  setLocale('zh-CN');
  const slots = new Map();
  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    if (typeof node !== 'object') return node;
    const elType = node.type;
    if (typeof elType === 'symbol') {
      return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) } };
    }
    if (elType === Select) {
      return node;
    }
    if (elType && typeof elType === 'object' && (elType.$$typeof === Symbol.for('react.context') || elType.$$typeof === Symbol.for('react.provider'))) {
      const ctx = elType._context ?? elType;
      const prevVal = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) } };
      } finally {
        ctx._currentValue = prevVal;
      }
    }
    const innerType = elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    const compFn = innerType && typeof innerType === 'object' && innerType.$$typeof === Symbol.for('react.forward_ref')
      ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
      : typeof innerType === 'function' ? innerType : null;
    if (compFn) {
      const compName = compFn.displayName || compFn.name || '';
      if (compName === 'Presence') {
        const ch = typeof node.props.children === 'function'
          ? node.props.children({ present: Boolean(node.props.present) })
          : node.props.present
            ? node.props.children
            : null;
        return resolve(ch, `${key}.p`);
      }
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
      let slot = slots.get(scopedKey);
      if (!slot) { slot = { states: [], refs: [], memos: [] }; slots.set(scopedKey, slot); }
      let sIdx = 0; let rIdx = 0; let mIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      internals.H = {
        useState(init) { const i = sIdx++; if (i >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init); return [slot.states[i], (n) => { slot.states[i] = typeof n === 'function' ? n(slot.states[i]) : n; }]; },
        useReducer(red, arg, init) { const i = sIdx++; if (i >= slot.states.length) slot.states.push(init ? init(arg) : arg); return [slot.states[i], (a) => { slot.states[i] = red(slot.states[i], a); }]; },
        useImperativeHandle() {},
        useTransition: () => [false, (fn) => fn()],
        useDeferredValue: (v) => v,
        use: (u) => u?._currentValue,
        useRef(init) { const i = rIdx++; if (i >= slot.refs.length) slot.refs.push({ current: init }); return slot.refs[i]; },
        useMemo(f, d) { const i = mIdx++; if (i >= slot.memos.length) slot.memos.push({ value: f(), deps: d }); else if (!d || d.some((v, idx) => !Object.is(v, slot.memos[i].deps?.[idx]))) slot.memos[i] = { value: f(), deps: d }; return slot.memos[i].value; },
        useCallback: (cb) => cb,
        useEffect() {},
        useLayoutEffect() {},
        useInsertionEffect() {},
        useDebugValue() {},
        useId: () => `id-${scopedKey}`,
        useContext: (c) => c?._currentValue,
        useSyncExternalStore: (_s, g) => g(),
      };
      try {
        return resolve(compFn(node.props), `${scopedKey}>`);
      } finally {
        internals.H = prevH;
      }
    }
    return node.props?.children !== undefined ? { ...node, props: { ...node.props, children: resolve(node.props.children, key) } } : node;
  }
  function findAll(tree, pred, out = []) {
    if (!tree || typeof tree !== 'object') return out;
    if (Array.isArray(tree)) { for (const x of tree) findAll(x, pred, out); return out; }
    if (pred(tree)) out.push(tree);
    if (tree.props?.children !== undefined) findAll(tree.props.children, pred, out);
    return out;
  }

  const calls = [];
  let isFs = false;
  const renderDash = () => resolve(React.createElement(AutomationDashboard, {
    snapshot: makeSnapshot({ isFullscreen: isFs }),
    actions: makeActions({
      onSelectProfileFilter: (p) => calls.push(['filter', p]),
      onToggleFullscreen: () => { isFs = !isFs; calls.push(['fs', isFs]); },
    }),
  }));
  let tree = renderDash();
  const profSel = findAll(tree, (n) => n.props?.['data-testid'] === 'automation-profile-filter')[0];
  profSel.props.onChange('all');
  profSel.props.onChange('ops');
  findAll(tree, (n) => n.props?.['data-testid'] === 'cron-job-card-job-1')[0].props.onClick();
  tree = renderDash();
  assert.ok(findAll(tree, (n) => n.props?.['data-testid'] === 'automation-docked-back-btn').length === 1);
  findAll(tree, (n) => n.props?.['data-testid'] === 'automation-docked-back-btn')[0].props.onClick();
  tree = renderDash();
  findAll(tree, (n) => n.props?.['data-testid'] === 'automation-fullscreen-btn')[0].props.onClick();
  tree = renderDash();
  assert.deepEqual(calls, [['filter', 'all'], ['filter', 'ops'], ['fs', true]]);

  // MobileHomeScreen ❖ hub menu & back buttons
  slots.clear();
  const homeModel = buildMobileHomeModel({
    activeSessionId: '',
    profiles: [{ name: 'default', displayName: 'Default' }],
    groups: [],
    sessions: [],
    profileName: 'default',
    searchQuery: '',
    collapsed: { bots: false, groups: false, sessions: false },
  });
  const mCalls = [];
  let curTab = 'chats';
  const renderHome = () => resolve(React.createElement(MobileHomeScreen, {
    homeTab: curTab,
    model: homeModel,
    allProfiles: [{ name: 'default', displayName: 'Default' }],
    groupAvatars: [],
    activeBotName: 'default',
    gatewayConnected: true,
    gatewayConnecting: false,
    searchOpen: false,
    settingsSnapshot: {
      isOpen: false, section: 'general', theme: 'obsidian-gold', locale: 'zh',
      fontPrefs: { uiFont: 'system', monoFont: 'jetbrains', sizeScale: 'medium' },
      activityVariant: 'surf-ribbon', conversationWidth: 'wide', presenceLayout: 'stage',
      gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 10 },
      profiles: { status: 'ready', data: [{ name: 'default', displayName: 'Default' }] },
      providerViews: { status: 'ready', data: [] },
      botManagement: { status: { status: 'ready' }, roster: [{ id: 'default', displayName: 'Default', model: 'gpt-4o', isDefault: true, hasDraft: false }], activeBotId: 'default', isBusy: false },
      settingsMcp: { status: 'ready', data: [] }, settingsSkills: { status: 'ready', data: [] }, settingsBusy: false,
    },
    modelDetails: [],
    onSelectHomeTab: (tab) => { curTab = tab; mCalls.push(['tab', tab]); },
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
    settingsActions: { onSelectBotSettle: () => {}, onOpenBotWizard: () => {} },
    automationSnapshot: makeSnapshot(),
    automationActions: makeActions({ onSelectProfileFilter: (p) => mCalls.push(['mfilter', p]) }),
  }));
  let mTree = renderHome();
  findAll(mTree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0].props.onClick();
  mTree = renderHome();
  findAll(mTree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-backdrop')[0].props.onClick();
  mTree = renderHome();
  findAll(mTree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0].props.onClick();
  mTree = renderHome();
  findAll(mTree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-automation')[0].props.onClick();
  mTree = renderHome();
  findAll(mTree, (n) => n.props?.['data-testid'] === 'mobile-automation-back-btn')[0].props.onClick();
  curTab = 'bots';
  mTree = renderHome();
  findAll(mTree, (n) => n.props?.['data-testid'] === 'mobile-bots-back-btn')[0].props.onClick();
  assert.deepEqual(mCalls, [['mfilter', 'all'], ['tab', 'automation'], ['tab', 'chats'], ['tab', 'chats']]);

  // Additional branch coverage for empty profileFilter/displayName, deselect toggle, blueprint category, localTab & forms
  slots.clear();
  const extraCalls = [];
  const jobsExtra = [
    makeSampleJob({ jobId: 'j-null-next', profile: 'unknown-bot', nextRunAt: null, noAgent: true }),
    makeSampleJob({ jobId: 'j-script', profile: 'ops', script: 'watch.py' }),
  ];
  const renderDashExtra = (overrides = {}) => resolve(React.createElement(AutomationDashboard, {
    snapshot: makeSnapshot({
      isFullscreen: false,
      profileFilter: '',
      profiles: [{ id: 'ops', displayName: '' }],
      jobsState: { status: 'ready', data: [jobsExtra[0]] },
      ...overrides,
    }),
    actions: makeActions({
      onSelectTab: (tab) => extraCalls.push(['dtab', tab]),
      onSelectProfileFilter: (p) => extraCalls.push(['df', p]),
      onTogglePauseJob: async (j) => { extraCalls.push(['dpause', j.jobId]); return { ok: true }; },
      onRunJobNow: async (j) => { extraCalls.push(['drun', j.jobId]); return { ok: true }; },
    }),
  }));
  let dTree = renderDashExtra({ profiles: [{ id: 'default', displayName: 'Default' }, { id: 'ops', displayName: '' }] });
  findAll(dTree, (n) => n.props?.['data-testid'] === 'cron-run-btn-j-null-next')[0].props.onClick();
  const fakeClickEvt = { isPropagationStopped: () => false, stopPropagation() {}, defaultPrevented: false, preventDefault() {} };
  findAll(dTree, (n) => n.props?.['data-testid'] === 'cron-toggle-j-null-next')[0].props.onClick(fakeClickEvt);
  findAll(dTree, (n) => n.props?.['data-testid'] === 'automation-status-filter')[0].props.onChange('paused');
  dTree = renderDashExtra({ profiles: [{ id: 'default', displayName: 'Default' }, { id: 'ops', displayName: '' }] });
  findAll(dTree, (n) => n.props?.['data-testid'] === 'automation-status-filter')[0].props.onChange('all');
  dTree = renderDashExtra({ profiles: [{ id: 'default', displayName: 'Default' }, { id: 'ops', displayName: '' }] });
  const cardBtn = findAll(dTree, (n) => n.props?.['data-testid'] === 'cron-job-card-j-null-next')[0];
  cardBtn.props.onClick();
  dTree = renderDashExtra({ profiles: [{ id: 'default', displayName: 'Default' }, { id: 'ops', displayName: '' }] });
  findAll(dTree, (n) => n.props?.['data-testid'] === 'automation-docked-back-btn')[0].props.onClick();
  // Select same card twice in fullscreen to exercise deselect branch
  dTree = renderDashExtra({ isFullscreen: true, profiles: [{ id: 'default', displayName: 'Default' }, { id: 'ops', displayName: '' }] });
  findAll(dTree, (n) => n.props?.['data-testid'] === 'cron-job-card-j-null-next')[0].props.onClick();
  dTree = renderDashExtra({ isFullscreen: true, profiles: [{ id: 'default', displayName: 'Default' }, { id: 'ops', displayName: '' }] });
  findAll(dTree, (n) => n.props?.['data-testid'] === 'cron-job-card-j-null-next')[0].props.onClick();
  // Switch to blueprints tab and filter non-'all' category
  dTree = renderDashExtra({ activeTab: 'blueprints' });
  const engineeringCat = findAll(dTree, (n) => n.props?.['data-testid'] === 'automation-category-filter')[0];
  engineeringCat.props.onChange('engineering');
  dTree = renderDashExtra({ activeTab: 'blueprints' });

  // MobileAutomationScreen without actions.onSelectTab (localTab) & profile chips / card actions
  slots.clear();
  const mobileActionsNoTab = makeActions({
    onSelectProfileFilter: (p) => extraCalls.push(['mf', p]),
    onTogglePauseJob: async (j) => { extraCalls.push(['mpause', j.jobId]); return { ok: true }; },
    onRunJobNow: async (j) => { extraCalls.push(['mrun', j.jobId]); return { ok: true }; },
    onCancelJobRun: async (j) => { extraCalls.push(['mcancel', j.jobId]); return { ok: true }; },
  });
  delete mobileActionsNoTab.onSelectTab;
  const mobileSnap = makeSnapshot({
    profileFilter: '',
    profiles: [{ id: 'default', displayName: '' }, { id: 'ops', displayName: 'Ops' }],
    jobsState: { status: 'ready', data: jobsExtra },
    runStatesByJobId: { 'j-null-next': { jobId: 'j-null-next', phase: 'queued', requestId: 'rq1', startedAtMs: 1, updatedAtMs: 2 } },
  });
  const renderMob = () => resolve(React.createElement(MobileAutomationScreen, {
    snapshot: mobileSnap,
    actions: mobileActionsNoTab,
    overlay: null,
    onChangeOverlay: (o) => extraCalls.push(['overlay', o?.kind ?? null]),
    onOpenSettingsGateway: () => {},
  }));
  let mobTree = renderMob();
  findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-auto-filter-btn')[0].props.onClick();
  mobTree = renderMob();
  findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-auto-profile-chip-all')[0].props.onClick();
  findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-auto-profile-chip-ops')[0].props.onClick();
  findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-auto-filter-done')[0].props.onClick();
  mobTree = renderMob();
  const mobCard = findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-cron-card-j-null-next')[0];
  mobCard.props.onClick();
  mobCard.props.onKeyDown({ key: 'Enter', preventDefault() {} });
  mobCard.props.onKeyDown({ key: ' ', preventDefault() {} });
  mobCard.props.onKeyDown({ key: 'Escape', preventDefault() {} });
  findAll(mobCard, (n) => n.type === 'button')[0].props.onClick();
  findAll(mobCard, (n) => n.props?.['data-testid'] !== undefined || n.props?.role === 'switch' || n.type === 'button').forEach((b) => {
    if (b.props?.role === 'switch') b.props.onClick(fakeClickEvt);
  });
  findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-blueprints')[0].props.onClick();
  mobTree = renderMob();
  findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-auto-filter-btn')[0].props.onClick();
  mobTree = renderMob();
  const bpCatOpt = findAll(mobTree, (n) => n.props?.['data-testid'] === 'mobile-auto-cat-opt-engineering')[0];
  bpCatOpt?.props?.onClick();
  mobTree = renderMob();
  assert.ok(extraCalls.some(([k]) => k === 'mrun'));
  assert.ok(extraCalls.some(([k]) => k === 'mpause'));

  // CronJobDetailPanel cancel + failed fallback message + action buttons
  slots.clear();
  const detailTree = resolve(React.createElement(CronJobDetailPanel, {
    job: makeSampleJob(),
    onClose: () => {},
    onTogglePause: async () => ({ ok: true }),
    onDelete: async () => ({ ok: true }),
    onRunNow: async () => ({ ok: true }),
    onCancelRun: async (j) => { extraCalls.push(['dcancel', j.jobId]); return { ok: true }; },
    onCopyText: async () => true,
    onNotify: (msg) => extraCalls.push(['notify', msg]),
    runState: {
      jobId: 'job-1',
      phase: 'running',
      requestId: 'r1',
      sessionId: 's1',
      admissionId: 'a1',
      startedAtMs: 1,
      updatedAtMs: 2,
    },
  }));
  const detailBtns = findAll(detailTree, (n) => n.type === 'button');
  for (const b of detailBtns) {
    if (b.props?.onClick) b.props.onClick(fakeClickEvt);
  }
  const failedDetailHtml = renderToStaticMarkup(React.createElement(CronJobDetailPanel, {
    job: makeSampleJob(),
    onClose: () => {},
    onTogglePause: async () => ({ ok: true }),
    onDelete: async () => ({ ok: true }),
    onRunNow: async () => ({ ok: true }),
    onCopyText: async () => false,
    onNotify: () => {},
    runState: { jobId: 'job-1', phase: 'failed', requestId: 'r2', startedAtMs: 1, updatedAtMs: 2, message: '' },
  }));
  assert.match(failedDetailHtml, /cron-detail-panel-job-1/);

  // CronJobCreateDialog invalid schedule + preset recovery + empty profiles
  slots.clear();
  const renderCreate = () => resolve(React.createElement(CronJobCreateDialog, {
    open: true,
    profiles: [],
    initialProfile: 'all',
    onCancel: () => {},
    onSubmit: async () => ({ ok: false, message: '' }),
    onNotify: () => {},
  }));
  let cTree = renderCreate();
  findAll(cTree, (n) => n.props?.['data-testid'] === 'cron-create-schedule')[0].props.onChange({ currentTarget: { value: '99 9 * * *' } });
  findAll(cTree, (n) => n.props?.['data-testid'] === 'cron-create-prompt')[0].props.onChange({ currentTarget: { value: 'run' } });
  findAll(cTree, (n) => n.props?.['data-testid'] === 'cron-create-repeat')[0].props.onChange({ currentTarget: { value: '0' } });
  cTree = renderCreate();
  await findAll(cTree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  cTree = renderCreate();
  findAll(cTree, (n) => typeof n.props?.['data-testid'] === 'string' && n.props['data-testid'].startsWith('cron-preset-'))[0].props.onClick();
  cTree = renderCreate();

  // resolveBlueprintText fallback when key missing and title/slug blank
  assert.equal(resolveBlueprintText({
    ...BUILTIN_BLUEPRINTS[0],
    titleKey: 'nonexistent.missing.key',
    title: '',
    slug: '',
  }).title, 'nonexistent.missing.key');
});

test('AutomationDashboard toggles isOpen true -> false -> true without React hooks mismatch (#300)', () => {
  setLocale('en');
  const slots = new Map();
  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    if (typeof node !== 'object') return node;
    const elType = node.type;
    if (typeof elType === 'symbol') {
      return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) } };
    }
    if (elType === Select) {
      return node;
    }
    if (elType && typeof elType === 'object' && (elType.$$typeof === Symbol.for('react.context') || elType.$$typeof === Symbol.for('react.provider'))) {
      const ctx = elType._context ?? elType;
      const prevVal = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) } };
      } finally {
        ctx._currentValue = prevVal;
      }
    }
    const innerType = elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    const compFn = innerType && typeof innerType === 'object' && innerType.$$typeof === Symbol.for('react.forward_ref')
      ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
      : typeof innerType === 'function' ? innerType : null;
    if (compFn) {
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
      let slot = slots.get(scopedKey);
      if (!slot) { slot = { hooks: null, state: [] }; slots.set(scopedKey, slot); }
      const order = [];
      let idx = 0;
      const pushHook = (kind, initFn) => {
        const cur = idx++;
        order.push(kind);
        if (slot.hooks && slot.hooks[cur] !== kind) {
          throw new Error(`Rendered different hooks than previous render at ${scopedKey}#${cur}: expected ${slot.hooks[cur]}, got ${kind}`);
        }
        return initFn(cur);
      };
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      internals.H = {
        useState(init) {
          return pushHook('useState', (i) => {
            if (i >= slot.state.length) slot.state.push(typeof init === 'function' ? init() : init);
            return [slot.state[i], (n) => { slot.state[i] = typeof n === 'function' ? n(slot.state[i]) : n; }];
          });
        },
        useReducer(red, arg, init) {
          return pushHook('useReducer', (i) => {
            if (i >= slot.state.length) slot.state.push(init ? init(arg) : arg);
            return [slot.state[i], (a) => { slot.state[i] = red(slot.state[i], a); }];
          });
        },
        useImperativeHandle() { pushHook('useImperativeHandle', (i) => { if (i >= slot.state.length) slot.state.push(undefined); }); },
        useTransition: () => pushHook('useTransition', (i) => { if (i >= slot.state.length) slot.state.push([false, (fn) => fn()]); return slot.state[i]; }),
        useDeferredValue: (v) => pushHook('useDeferredValue', (i) => { if (i >= slot.state.length) slot.state.push(v); return v; }),
        use: (u) => u?._currentValue,
        useRef(init) {
          return pushHook('useRef', (i) => {
            if (i >= slot.state.length) slot.state.push({ current: init });
            return slot.state[i];
          });
        },
        useMemo(f, d) {
          return pushHook('useMemo', (i) => {
            if (i >= slot.state.length) slot.state.push({ value: f(), deps: d });
            else if (!d || d.some((v, j) => !Object.is(v, slot.state[i].deps?.[j]))) slot.state[i] = { value: f(), deps: d };
            return slot.state[i].value;
          });
        },
        useCallback: (cb) => pushHook('useCallback', (i) => { if (i >= slot.state.length) slot.state.push(cb); return cb; }),
        useEffect() { pushHook('useEffect', (i) => { if (i >= slot.state.length) slot.state.push(undefined); }); },
        useLayoutEffect() { pushHook('useLayoutEffect', (i) => { if (i >= slot.state.length) slot.state.push(undefined); }); },
        useInsertionEffect() { pushHook('useInsertionEffect', (i) => { if (i >= slot.state.length) slot.state.push(undefined); }); },
        useDebugValue() {},
        useId: () => pushHook('useId', (i) => { if (i >= slot.state.length) slot.state.push(`id-${scopedKey}`); return slot.state[i]; }),
        useContext: (c) => c?._currentValue,
        useSyncExternalStore: (_s, g) => pushHook('useSyncExternalStore', (i) => { if (i >= slot.state.length) slot.state.push(undefined); return g(); }),
      };
      try {
        const rendered = compFn(node.props);
        if (!slot.hooks) {
          slot.hooks = order;
        } else {
          assert.equal(order.length, slot.hooks.length, `Rendered fewer/more hooks at ${scopedKey}`);
        }
        return resolve(rendered, `${scopedKey}>`);
      } finally {
        internals.H = prevH;
      }
    }
    return node.props?.children !== undefined ? { ...node, props: { ...node.props, children: resolve(node.props.children, key) } } : node;
  }

  const actions = makeActions();
  const openTree = resolve(React.createElement(AutomationDashboard, { snapshot: makeSnapshot({ isOpen: true }), actions }));
  assert.ok(openTree);
  const closedTree = resolve(React.createElement(AutomationDashboard, { snapshot: makeSnapshot({ isOpen: false }), actions }));
  assert.equal(closedTree, null);
  const reopenedTree = resolve(React.createElement(AutomationDashboard, { snapshot: makeSnapshot({ isOpen: true }), actions }));
  assert.ok(reopenedTree);
});
