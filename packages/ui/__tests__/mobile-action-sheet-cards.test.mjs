import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeCronJobRow } from '@hermes-flux/core';

import { setLocale, t } from '../dist/i18n/index.js';
import {
  MobileApprovalModeSheet,
  MobileModelPickerSheet,
  MobileWorkspaceShell,
} from '../dist/components-react/mobile/index.js';
import { MobileAutomationScreen } from '../dist/components-react/automation/MobileAutomationScreen.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';
import {
  makeSettingsActions,
  makeWorkspaceActions,
  makeWorkspaceSnapshot,
  textContent,
} from './helpers/mobilePageFixtures.mjs';

const UI_STYLES = path.resolve(import.meta.dirname, '../src/styles');

function makeWindowBus() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) ?? []) {
        fn(event);
      }
      return !event.defaultPrevented;
    },
  };
}

function createActionSheetHarness(initialSheet, snapshotOverrides = {}, actionOverrides = {}) {
  let snapshot = makeWorkspaceSnapshot({
    activePane: 'home',
    homeTab: 'chats',
    actionSheet: initialSheet,
    ...snapshotOverrides,
  });
  const actions = makeWorkspaceActions(makeSettingsActions(), actionOverrides);
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(MobileWorkspaceShell, { snapshot, actions }),
  );
  return {
    get tree() {
      return mounted.tree;
    },
    setSnapshot(patch) {
      snapshot = { ...snapshot, ...patch };
      return mounted.rerender();
    },
    rerender() {
      return mounted.rerender();
    },
    unmount() {
      mounted.unmount();
    },
  };
}

function countMenuCards(tree) {
  const sheet = findByTestId(tree, 'mobile-action-sheet');
  assert.ok(sheet, '必须渲染 mobile-action-sheet');
  return findAll(sheet, (n) => n.props?.className === 'm-menu-card').length;
}

test('mobile action sheet groups actions into semantic cards across entity kinds and move-folder', () => {
  setLocale('zh-CN');
  const prevWin = globalThis.window;
  globalThis.window = makeWindowBus();
  try {
    const h = createActionSheetHarness(
      { kind: 'session', id: 'sess-1', title: '调试任务', isDone: false },
      {
        projects: [{ id: 'p-1', name: 'Flux', path: '/repo', archived: false }],
        folders: [{ id: 'fld-1', name: '重点跟进' }],
      },
    );

    // 1. 普通会话：3 张语义卡片（常用 / 组织归档 / 独立危险卡），主菜单隐藏标题与关闭叉
    assert.equal(countMenuCards(h.tree), 3);
    assert.equal(findAll(h.tree, (n) => n.props?.className === 'm-action-sheet__groups').length, 1);
    const mainSheet = findByTestId(h.tree, 'mobile-action-sheet');
    assert.ok(findAll(mainSheet, (n) => n.props?.className === 'sr-only').length >= 1, '主菜单标题必须隐藏为 sr-only');
    assert.equal(findAll(mainSheet, (n) => n.props?.['aria-label'] === t('mobile.common.close')).length, 0);

    // 2. 群聊：3 张语义卡片
    h.setSnapshot({ actionSheet: { kind: 'group', id: 'grp-1', title: '设计群', isDone: false } });
    assert.equal(countMenuCards(h.tree), 3);

    // 3. 文件夹：2 张语义卡片
    h.setSnapshot({ actionSheet: { kind: 'folder', id: 'fld-1', title: '重点跟进' } });
    assert.equal(countMenuCards(h.tree), 2);

    // 4. 专职智能体：1 张卡片 + 受保护提示卡，无危险卡
    h.setSnapshot({
      actionSheet: { kind: 'bot', id: 'default', title: '大总管', isProtected: true },
    });
    assert.equal(countMenuCards(h.tree), 1);
    assert.equal(findAll(h.tree, (n) => n.props?.className === 'm-action-sheet__protected').length, 1);

    // 5. 移动到文件夹：存在项目/文件夹时分 2 张卡；均为空时仅 1 张操作卡；子步骤显示返回与标题但无叉
    h.setSnapshot({
      actionSheet: {
        kind: 'session',
        id: 'sess-1',
        title: '调试任务',
        currentContainerId: 'fld-1',
        step: 'move-folder',
      },
    });
    assert.equal(countMenuCards(h.tree), 2);
    assert.ok(findByTestId(h.tree, 'mobile-action-move-folder'));
    const subSheet = findByTestId(h.tree, 'mobile-action-sheet');
    assert.ok(findAll(subSheet, (n) => typeof n.props?.className === 'string' && !n.props.className.includes('sr-only') && textContent(n) === t('mobile.actionSheet.moveFolderTitle')).length >= 1, '子步骤必须显示标题');
    assert.equal(findAll(subSheet, (n) => n.props?.['aria-label'] === t('mobile.settings.backAria')).length, 1);
    assert.equal(findAll(subSheet, (n) => n.props?.['aria-label'] === t('mobile.common.close')).length, 0);

    h.setSnapshot({
      projects: [],
      folders: [],
      actionSheet: {
        kind: 'session',
        id: 'sess-1',
        title: '调试任务',
        step: 'move-folder',
      },
    });
    assert.equal(countMenuCards(h.tree), 1);
    h.unmount();
  } finally {
    globalThis.window = prevWin;
  }
});

test('mobile action sheet requires two-step confirmation before deleting a session and supports back/cancel', () => {
  setLocale('zh-CN');
  const prevWin = globalThis.window;
  const prevCustomEvent = globalThis.CustomEvent;
  const win = makeWindowBus();
  globalThis.window = win;
  if (typeof globalThis.CustomEvent !== 'function') {
    globalThis.CustomEvent = class MockCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.cancelable = Boolean(init.cancelable);
        this.defaultPrevented = false;
      }
      preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
      }
    };
  }
  try {
    const deleted = [];
    let closedCount = 0;
    const sheet = { kind: 'session', id: 'sess-42', title: '线上排查记录', isDone: false };
    const h = createActionSheetHarness(
      sheet,
      {},
      {
        onActionDelete: (target) => deleted.push(target),
        onCloseActionSheet: () => {
          closedCount += 1;
        },
      },
    );

    const openConfirm = () => {
      const delBtn = findAll(h.tree, (n) => n.props?.['data-sheet-action'] === 'delete')[0];
      assert.ok(delBtn, '主菜单必须保留删除会话按钮');
      delBtn.props.onClick();
      h.rerender();
    };

    // 首次点按「删除会话」仅进入确认步骤，不调用删除回调或关闭抽屉
    openConfirm();
    assert.equal(deleted.length, 0);
    assert.equal(closedCount, 0);
    const confirmBox = findByTestId(h.tree, 'mobile-action-confirm-delete-session');
    assert.ok(confirmBox);
    const sheetEl = findByTestId(h.tree, 'mobile-action-sheet');
    assert.ok(sheetEl);
    assert.ok(textContent(sheetEl).includes(t('ctx.deleteSessionTitle')));
    assert.ok(
      textContent(confirmBox).includes(t('ctx.confirmDeleteSession', { name: sheet.title })),
    );

    // 系统返回键应仅退回主菜单，不删除也不关闭抽屉
    const backEvent = new globalThis.CustomEvent('hermes-mobile-back', { cancelable: true });
    assert.equal(win.dispatchEvent(backEvent), false);
    h.rerender();
    assert.equal(deleted.length, 0);
    assert.equal(closedCount, 0);
    assert.equal(findByTestId(h.tree, 'mobile-action-confirm-delete-session'), null);

    // 再次进入确认后点击「取消」回到主菜单
    openConfirm();
    const cancelBtn = findByTestId(h.tree, 'mobile-action-confirm-delete-session-cancel');
    assert.ok(cancelBtn);
    cancelBtn.props.onClick();
    h.rerender();
    assert.equal(deleted.length, 0);
    assert.equal(closedCount, 0);
    assert.equal(findByTestId(h.tree, 'mobile-action-confirm-delete-session'), null);

    // 再次进入确认后点击确认删除按钮才真正触发 onActionDelete 和关闭抽屉
    openConfirm();
    const confirmBtn = findByTestId(h.tree, 'mobile-action-confirm-delete-session-btn');
    assert.ok(confirmBtn);
    confirmBtn.props.onClick();
    h.rerender();
    assert.deepEqual(deleted, [sheet]);
    assert.equal(closedCount, 1);

    h.unmount();
  } finally {
    globalThis.window = prevWin;
    globalThis.CustomEvent = prevCustomEvent;
  }
});

test('issue #90: mobile automation keeps safe-area clearance scoped away from sheets and renders title-less single-row pill header with refined cards', () => {
  setLocale('zh-CN');
  const css = fs.readFileSync(path.join(UI_STYLES, 'automation.css'), 'utf8');

  const phoneBarMatch = css.match(/\.auto-ds\.auto-phone\s*>\s*\.auto-bar\s*\{([^}]*)\}/);
  assert.ok(phoneBarMatch, '必须为 .auto-ds.auto-phone > .auto-bar 单独声明安全区规则');
  assert.match(phoneBarMatch[1], /min-height:\s*calc\(48px\s*\+\s*env\(safe-area-inset-top,\s*0px\)\)/);
  assert.match(phoneBarMatch[1], /padding:\s*calc\(env\(safe-area-inset-top,\s*0px\)\s*\+\s*4px\)\s+12px\s+4px/);

  const sharedBarMatch = css.match(/\.auto-ds:is\(\.auto-phone,\s*\.auto-sheet\)\s*\.auto-bar\s*\{([^}]*)\}/);
  assert.ok(sharedBarMatch);
  assert.doesNotMatch(sharedBarMatch[1], /safe-area-inset-top/, '底部抽屉 .auto-sheet .auto-bar 不得叠加顶部安全区');

  const phoneJobRows = [...css.matchAll(/\.auto-ds\.auto-phone\s+\.job-row\s*\{([^}]*)\}/g)].map((m) => m[1]).join('\n');
  assert.match(phoneJobRows, /box-shadow:\s*var\(--shadow-card\)/);
  assert.match(css, /\.auto-ds\.auto-phone\s+\.job-row,\s*\.auto-ds\s+\.task-card/);

  const ownerMatch = css.match(/\.auto-ds\.auto-phone\s+\.job-owner\s*\{([^}]*)\}/);
  assert.ok(ownerMatch);
  assert.doesNotMatch(ownerMatch[1], /border-top/, '精修移动端卡片不得保留冗余的 job-owner 顶部分割线');

  const html = renderToStaticMarkup(
    React.createElement(MobileAutomationScreen, {
      snapshot: {
        isOpen: true,
        aggregate: true,
        activeTab: 'jobs',
        gatewayConnected: true,
        gateways: [{ id: 'gw-1', name: 'Local', status: 'connected', enabled: true }],
        profiles: [{ id: 'bot', displayName: 'Bot' }],
        profileFilter: 'all',
        jobsState: {
          status: 'ready',
          data: [
            {
              ...normalizeCronJobRow({
                id: 'job-1',
                profile: 'bot',
                name: 'Daily Brief',
                prompt: 'Brief',
                schedule: '0 9 * * *',
              }),
              gatewayId: 'gw-1',
            },
          ],
        },
        blueprintsState: { status: 'ready', data: [] },
        runStatesByJobId: {},
        pendingJobIds: [],
      },
      actions: { onClose: () => {} },
      overlay: null,
      onChangeOverlay: () => {},
      onOpenSettingsGateway: () => {},
    }),
  );
  assert.match(html, /data-atom="tabs-list"[^>]*data-variant="pill"/);
  assert.doesNotMatch(html, /<h2\b/, '移动端顶栏不得再渲染冗余的「自动化」标题');
  assert.doesNotMatch(html, /data-testid="mobile-auto-filter-btn"/, '移动端顶栏不得再渲染过滤按钮');
  assert.doesNotMatch(html, /data-testid="automation-refresh-btn"/, '移动端顶栏不得再渲染刷新按钮');
  assert.doesNotMatch(html, /每天 09:00\s*·\s*<\//);
  assert.match(html, /class="auto-bar-actions"[\s\S]*?data-testid="mobile-automation-search-btn"[\s\S]*?data-testid="mobile-automation-create-trigger"/);
  assert.match(html, /data-variant="default"[^>]*data-testid="mobile-automation-create-trigger"|data-testid="mobile-automation-create-trigger"[^>]*data-variant="default"/);
  assert.match(html, /rounded-full[^>]*data-testid="mobile-automation-create-trigger"|data-testid="mobile-automation-create-trigger"[^>]*rounded-full/);

  const rootBarMatch = css.match(/\.auto-ds\.m-auto-root\s*>\s*\.auto-bar\s*\{([^}]*)\}/);
  assert.ok(rootBarMatch, '必须为 .auto-ds.m-auto-root > .auto-bar 单独声明单行对称网格样式');
  assert.match(rootBarMatch[1], /display:\s*grid/);
  assert.match(rootBarMatch[1], /background:\s*var\(--background\)/);
  assert.match(rootBarMatch[1], /border-bottom:\s*var\(--line\)/);
  assert.match(css, /@container\s*\(max-width:364px\)\s*\{[\s\S]*?\.auto-ds\.m-auto-root\s*>\s*\.auto-bar\s*\{[^}]*grid-template-columns:\s*36px\s+minmax\(0,\s*1fr\)\s+auto/);
});

test('mobile model picker sheet hides header and close button, groups providers into cards, and uses purple border without checkmark', () => {
  setLocale('zh-CN');
  const multiProviderDetails = [
    { id: 'openai/gpt-5.2', provider: 'openai', providerName: 'OpenAI', name: 'GPT-5.2', contextLength: 400000 },
    { id: 'openai/o3-mini', provider: 'openai', providerName: 'OpenAI', name: 'o3-mini', contextLength: 200000 },
    { id: 'anthropic/claude-sonnet-4', provider: 'anthropic', providerName: 'Anthropic', name: 'Claude Sonnet 4', contextLength: 200000 },
    { id: 'anthropic/claude-opus-4', provider: 'anthropic', providerName: 'Anthropic', name: 'Claude Opus 4', contextLength: 200000 },
    { id: 'google/gemini-2.5-pro', provider: 'google', providerName: 'Google', name: 'Gemini 2.5 Pro', contextLength: 1000000 },
    { id: 'google/gemini-2.5-flash', provider: 'google', providerName: 'Google', name: 'Gemini 2.5 Flash', contextLength: 1000000 },
    { id: 'google/gemini-2.0', provider: 'google', providerName: 'Google', name: 'Gemini 2.0', contextLength: 1000000 },
  ];
  const multiHtml = renderToStaticMarkup(
    React.createElement(MobileModelPickerSheet, {
      open: true,
      selectedModel: 'openai/gpt-5.2',
      currentProvider: 'openai',
      reasoningLevel: 'high',
      availableModels: multiProviderDetails.map((d) => d.id),
      modelDetails: multiProviderDetails,
      onSelectModel: () => {},
      onSelectReasoning: () => {},
      onClose: () => {},
    }),
  );
  assert.match(multiHtml, /m-model-sheet/);
  assert.ok(
    multiHtml.includes(`class="sr-only">${t('mobile.stage.modelPickerTitle')}</h2>`),
    '标题必须隐藏为 sr-only 无障碍标签',
  );
  assert.doesNotMatch(multiHtml, /aria-label="关闭"/, '切换模型弹框不得再渲染关闭叉按钮');
  assert.doesNotMatch(multiHtml, /m-sheet-option__check/, '选中模型不得渲染对号图标');
  assert.equal(multiHtml.match(/class="m-model-group"/g)?.length, 3, '多供应商必须按供应商拆为 3 组卡片');
  assert.equal(multiHtml.match(/class="m-menu-card"/g)?.length, 3);
  assert.match(multiHtml, /m-sheet-search/);
  assert.match(multiHtml, /data-testid="mobile-model-reasoning-bar"/);

  const singleHtml = renderToStaticMarkup(
    React.createElement(MobileModelPickerSheet, {
      open: true,
      selectedModel: 'openai/gpt-5.2',
      currentProvider: 'openai',
      availableModels: ['openai/gpt-5.2', 'openai/o3-mini'],
      modelDetails: multiProviderDetails.slice(0, 2),
      onSelectModel: () => {},
      onClose: () => {},
    }),
  );
  assert.equal(singleHtml.match(/class="m-model-group"/g)?.length ?? 0, 0);
  assert.equal(singleHtml.match(/class="m-menu-card"/g)?.length, 1, '单供应商必须包裹在单张 m-menu-card 内');

  const mobileCss = fs.readFileSync(path.join(UI_STYLES, 'mobile-shell.css'), 'utf8');
  assert.match(mobileCss, /\.m-model-sheet\s+\.model-source-rail__pill\.is-mobile\s*\{[^}]*height:\s*30px/);
  assert.match(mobileCss, /\.m-model-sheet\s+\.model-source-rail__pill\.is-mobile::after\s*\{/);
  assert.match(mobileCss, /\.m-model-sheet\s+\.model-source-rail__pill\.is-mobile\.is-active\s*\{[^}]*border-color:\s*var\(--primary-border\)/);
  assert.match(mobileCss, /\.m-model-sheet\s+\.model-source-rail__fade--left\s*\{[^}]*var\(--background\)/);
  assert.match(mobileCss, /\.m-model-sheet\s+\.m-sheet-search[\s\S]*?height:\s*38px/);
  assert.match(mobileCss, /\.m-model-sheet\s+\.m-menu-card\s+\.m-sheet-option\[data-active="true"\][\s\S]*?box-shadow:\s*inset 0 0 0 1px var\(--primary-border\)/);
  assert.match(mobileCss, /\.m-model-sheet\s+\.m-menu-card\s+\.m-sheet-option\[data-active="true"\]\s+\.m-sheet-option__title\s*\{[^}]*color:\s*var\(--info\)/);
  assert.match(mobileCss, /\.m-model-sheet\s+\.m-sheet-reasoning\s*\{[^}]*border-radius:\s*var\(--radius-window\)/);
});

test('mobile approval mode sheet hides header and close button, uses single card with icons, and highlights active row with purple border without checkmark', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(MobileApprovalModeSheet, {
      open: true,
      approvalMode: 'smart',
      onSelectApprovalMode: () => {},
      onClose: () => {},
    }),
  );
  assert.match(html, /m-approval-sheet/);
  assert.ok(
    html.includes(`class="sr-only">${t('dock.approval')}</h2>`),
    '审批方式弹框标题必须隐藏为 sr-only 无障碍标签',
  );
  assert.doesNotMatch(html, /aria-label="关闭"/, '审批方式弹框不得再渲染关闭叉按钮');
  assert.doesNotMatch(html, /m-sheet-option__check/, '选中审批方式不得渲染对号图标');
  assert.equal(html.match(/data-sheet-card="true"/g)?.length, 1);
  assert.equal(html.match(/data-card-option="true"/g)?.length, 3);
  assert.equal(html.match(/data-option-tile="true"/g)?.length, 3);
  assert.match(html, /m-approval-sheet__icon--off/);
  assert.match(html, /data-card-option="true"[^>]*data-approval-mode="smart"[^>]*data-active="true"[^>]*aria-pressed="true"/);
  assert.match(html, /border-primary-border/);
  assert.match(html, /bg-primary-subtle/);

  const mobileCss = fs.readFileSync(path.join(UI_STYLES, 'mobile-shell.css'), 'utf8');
  assert.match(mobileCss, /\.m-approval-sheet\s+\.m-menu-card\s+\.m-sheet-option\[data-active="true"\][\s\S]*?box-shadow:\s*inset 0 0 0 1px var\(--primary-border\)/);
  assert.match(mobileCss, /\.m-approval-sheet\s+\.m-menu-card\s+\.m-sheet-option\[data-active="true"\]\s+\.m-sheet-option__title\s*\{[^}]*color:\s*var\(--info\)/);
  assert.match(mobileCss, /\.m-approval-sheet\s+\.m-approval-sheet__icon--off\s*\{[^}]*var\(--warning\)/);
  assert.match(mobileCss, /\.hf-dialog-sheet\.m-bottom-sheet\.m-action-sheet\s*\{[^}]*padding:\s*10px 14px/);
  assert.match(mobileCss, /\.hf-dialog-sheet\.m-bottom-sheet\.m-model-sheet\s*\{[^}]*padding:\s*10px 14px/);
});
