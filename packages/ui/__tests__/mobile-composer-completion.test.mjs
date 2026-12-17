/**
 * MobileMorphingComposer 斜杠命令、技能、@文件补全浮层与徽章交互单测
 * (packages/ui/__tests__/mobile-composer-completion.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {
  MobileBotHubScreen,
  MobileBotSubpagePanel,
  MobileBotWizardSheet,
  MobileConversationScreen,
  MobileHomeScreen,
  MobileInspectorScreen,
  MobileMorphingComposer,
  MobileNewChatSheet,
  MobileSettingsPage,
  MobileSubagentSheet,
  MobileWorkspaceShell,
} from '../dist/components-react/mobile/index.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';

function makeBaseComposerProps(overrides = {}) {
  return {
    inputId: 'mobile-stage-prompt-input',
    placeholder: 'Message or /command...',
    selectedModel: 'gpt-4o-mini',
    currentProvider: 'openai',
    availableModels: ['gpt-4o-mini'],
    modelDetails: [],
    attachments: [],
    onSend: () => {},
    onSelectModel: () => {},
    ...overrides,
  };
}

test('MobileMorphingComposer: popper selection strips token, badges assemble on send, Backspace & Escape work', () => {
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const docListeners = new Map();
  globalThis.document = {
    activeElement: null,
    addEventListener: (type, fn) => docListeners.set(type, fn),
    removeEventListener: (type) => docListeners.delete(type),
  };
  globalThis.requestAnimationFrame = (fn) => {
    fn();
    return 1;
  };

  try {
    const sent = [];
    const draftChanges = [];
    const selectedSlashes = [];
    const selectedMentions = [];
    const removedBadges = [];
    let dismissed = 0;

    let props = makeBaseComposerProps({
      slashItems: [
        { name: '/usage', description: 'Token usage', isSkill: false },
        { name: '/e2e-echo', description: 'Skill', isSkill: true },
      ],
      slashPopperOpen: true,
      mentionItems: [
        { type: 'file', name: 'src/alpha-notes.txt', detail: 'txt' },
        { type: 'agent', name: 'reviewer', detail: 'Reviewer' },
      ],
      mentionPopperOpen: false,
      badges: [
        { id: 'b-cmd', type: 'command', name: '/diff', rawText: '/diff' },
        { id: 'b-file', type: 'file', name: 'alpha-notes.txt', path: 'src/alpha-notes.txt', rawText: '@src/alpha-notes.txt' },
      ],
      onSend: (txt) => sent.push(txt),
      onDraftChange: (txt, caret) => draftChanges.push({ txt, caret }),
      onSelectSlashItem: (cmd) => selectedSlashes.push(cmd),
      onSelectMentionItem: (item) => selectedMentions.push(item),
      onRemoveBadge: (id) => removedBadges.push(id),
      onDismissPoppers: () => {
        dismissed += 1;
      },
    });

    let insideComposer = false;
    const refOverrides = {
      focus() {},
      setSelectionRange() {},
      style: {},
      scrollHeight: 28,
      selectionStart: 0,
      selectionEnd: 0,
      contains: () => insideComposer,
    };
    const driver = createHookDriver(refOverrides);
    const mounted = driver.mount(() => React.createElement(MobileMorphingComposer, props));

    // 1. Popper wrap & badges wrap rendered
    const popperWrap = findAll(mounted.tree, (n) => n?.props?.className?.includes('m-composer__popper-wrap'))[0];
    assert.ok(popperWrap, 'm-composer__popper-wrap must render when slashPopperOpen');
    const badgesWrap = findAll(mounted.tree, (n) => n?.props?.className?.includes('m-composer__badges'))[0];
    assert.ok(badgesWrap, 'm-composer__badges must render when badges exist');

    // 2. Typing in textarea fires onDraftChange (both explicit selectionStart & undefined fallback)
    const textarea = findAll(mounted.tree, (n) => n?.type === 'textarea')[0];
    assert.ok(textarea);
    textarea.props.onChange({ target: { value: 'hi /us post', selectionStart: undefined } });
    mounted.rerender();
    assert.deepEqual(draftChanges.at(-1), { txt: 'hi /us post', caret: 11 });
    textarea.props.onChange({ target: { value: 'hi /us post', selectionStart: 6 } });
    mounted.rerender();
    assert.deepEqual(draftChanges.at(-1), { txt: 'hi /us post', caret: 6 });

    // 3. Clicking slash item in popper strips /us token (mid-string 'hi /us post' AND leading '/us')
    refOverrides.selectionStart = 6;
    refOverrides.selectionEnd = 6;
    const popperWrapFresh = findAll(mounted.tree, (n) => n?.props?.className?.includes('m-composer__popper-wrap'))[0];
    popperWrapFresh.props.onClick({
      target: {
        closest: (sel) =>
          sel === '.slash-item-option'
            ? {
                getAttribute: (k) => (k === 'data-command' ? '/usage' : k === 'data-is-skill' ? 'false' : null),
              }
            : null,
      },
    });
    mounted.rerender();
    assert.equal(selectedSlashes.length, 1);
    assert.equal(selectedSlashes[0].name, '/usage');

    // Leading '/us' token at index 0 (no prefix/suffix)
    const taLead = findAll(mounted.tree, (n) => n?.type === 'textarea')[0];
    taLead.props.onChange({ target: { value: '/us', selectionStart: 3 } });
    mounted.rerender();
    refOverrides.selectionStart = 3;
    refOverrides.selectionEnd = 3;
    const popperWrapLead = findAll(mounted.tree, (n) => n?.props?.className?.includes('m-composer__popper-wrap'))[0];
    popperWrapLead.props.onClick({
      target: {
        closest: (sel) =>
          sel === '.slash-item-option'
            ? {
                getAttribute: (k) => (k === 'data-command' ? '/usage' : k === 'data-is-skill' ? 'false' : null),
              }
            : null,
      },
    });
    mounted.rerender();

    // Unknown slash command (not in slashItems) + no matching token in text + null selectionStart + blank data-command
    refOverrides.selectionStart = null;
    const popperWrapUnk = findAll(mounted.tree, (n) => n?.props?.className?.includes('m-composer__popper-wrap'))[0];
    popperWrapUnk.props.onClick({
      target: {
        closest: (sel) =>
          sel === '.slash-item-option'
            ? {
                getAttribute: (k) => (k === 'data-command' ? '/fallback-cmd' : k === 'data-is-skill' ? 'true' : null),
              }
            : null,
      },
    });
    popperWrapUnk.props.onClick({
      target: {
        closest: (sel) =>
          sel === '.slash-item-option' ? { getAttribute: () => '' } : null,
      },
    });
    mounted.rerender();
    assert.equal(selectedSlashes.length, 3);
    assert.equal(selectedSlashes[2].isSkill, true);

    // 4. Clicking mention item in popper (file, fallback agent, blank ignored, non-option click)
    props = { ...props, slashPopperOpen: false, mentionPopperOpen: true };
    mounted.rerender();
    const textareaAfterSlash = findAll(mounted.tree, (n) => n?.type === 'textarea')[0];
    textareaAfterSlash.props.onChange({ target: { value: '@src/al', selectionStart: 7 } });
    mounted.rerender();
    refOverrides.selectionStart = 7;
    refOverrides.selectionEnd = 7;
    const mentionPopperWrap = findAll(mounted.tree, (n) => n?.props?.className?.includes('m-composer__popper-wrap'))[0];
    mentionPopperWrap.props.onClick({
      target: {
        closest: (sel) =>
          sel === '.mention-item-option'
            ? {
                getAttribute: (k) => (k === 'data-mention' ? 'src/alpha-notes.txt' : k === 'data-type' ? 'file' : null),
              }
            : null,
      },
    });
    mentionPopperWrap.props.onClick({
      target: {
        closest: (sel) =>
          sel === '.mention-item-option'
            ? {
                getAttribute: (k) => (k === 'data-mention' ? 'custom-agent' : k === 'data-type' ? 'agent' : null),
              }
            : null,
      },
    });
    mentionPopperWrap.props.onClick({
      target: {
        closest: (sel) => (sel === '.mention-item-option' ? { getAttribute: () => '' } : null),
      },
    });
    mentionPopperWrap.props.onClick({ target: { closest: () => null } });
    mounted.rerender();
    assert.equal(selectedMentions.length, 2);
    assert.equal(selectedMentions[0].type, 'file');
    assert.equal(selectedMentions[1].type, 'agent');

    // 5. Outside pointerdown dismisses open poppers; null target or inside composer does not
    const pointerdownHandler = docListeners.get('pointerdown');
    assert.equal(typeof pointerdownHandler, 'function');
    pointerdownHandler({ target: null });
    insideComposer = true;
    pointerdownHandler({ target: {} });
    assert.equal(dismissed, 0);
    insideComposer = false;
    pointerdownHandler({ target: {} });
    assert.equal(dismissed, 1);

    // 6. Escape key dismisses open popper
    let escPrevented = false;
    const taForKeys = findAll(mounted.tree, (n) => n?.type === 'textarea')[0];
    taForKeys.props.onKeyDown({
      key: 'Escape',
      preventDefault: () => {
        escPrevented = true;
      },
    });
    assert.equal(escPrevented, true);
    assert.equal(dismissed, 2);

    // 7. Backspace at caret 0 removes last badge
    props = { ...props, mentionPopperOpen: false };
    mounted.rerender();
    refOverrides.selectionStart = 0;
    refOverrides.selectionEnd = 0;
    let bsPrevented = false;
    const taForBs = findAll(mounted.tree, (n) => n?.type === 'textarea')[0];
    taForBs.props.onKeyDown({
      key: 'Backspace',
      preventDefault: () => {
        bsPrevented = true;
      },
    });
    assert.equal(bsPrevented, true);
    assert.deepEqual(removedBadges, ['b-file']);

    // 8. Clicking remove-badge button invokes onRemoveBadge (non-button & empty id ignored)
    const badgesWrap2 = findAll(mounted.tree, (n) => n?.props?.className?.includes('m-composer__badges'))[0];
    badgesWrap2.props.onClick({ target: { closest: () => null } });
    badgesWrap2.props.onClick({
      target: {
        closest: (sel) =>
          sel === '[data-action="remove-badge"]' ? { getAttribute: () => '' } : null,
      },
    });
    badgesWrap2.props.onClick({
      target: {
        closest: (sel) =>
          sel === '[data-action="remove-badge"]' ? { getAttribute: () => 'b-cmd' } : null,
      },
    });
    assert.deepEqual(removedBadges, ['b-file', 'b-cmd']);

    // 9. draftOverride populates text and unlocks send; submit assembles command + file + text
    props = { ...props, draftOverride: { text: 'extra note', version: 1 } };
    mounted.rerender();
    mounted.rerender();
    const taAfterDraft = findAll(mounted.tree, (n) => n?.type === 'textarea')[0];
    assert.equal(taAfterDraft.props.value, 'extra note');

    const sendBtn = findAll(
      mounted.tree,
      (n) => n?.type === 'button' && n?.props?.className === 'm-composer__send-btn' && !n?.props?.disabled,
    )[0];
    assert.ok(sendBtn, 'Send button must be enabled with badges + text');
    sendBtn.props.onClick();
    mounted.rerender();
    assert.deepEqual(sent, ['/diff @src/alpha-notes.txt extra note']);

    mounted.unmount();
  } finally {
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test('MobileConversationScreen & MobileWorkspaceShell pass completion props and render mobile-stage-notice testid', () => {
  const driver = createHookDriver({}, { shallowComponents: [MobileMorphingComposer] });
  const snapshot = {
    activePane: 'stage',
    gatewayConnected: true,
    activeFocus: { type: 'session', sessionId: 's1' },
    activeSessionId: 's1',
    activeBotDisplayName: 'Default',
    activeBotAvatar: '',
    profiles: [],
    sessions: [],
    archivedSessions: [],
    groupRooms: [],
    projects: [],
    dockNotice: 'Usage: 42 tokens',
    isStreaming: false,
    selectedModel: 'gpt-4o-mini',
    availableModels: ['gpt-4o-mini'],
    modelDetails: [],
    attachments: [],
    sideAgentCapsules: [],
    slashItems: [{ name: '/usage', description: 'Usage' }],
    slashPopperOpen: true,
    mentionItems: [{ type: 'file', name: 'README.md', detail: '' }],
    mentionPopperOpen: false,
    composerBadges: [{ id: 'b1', type: 'command', name: '/usage', rawText: '/usage' }],
    composerDraftOverride: { text: 'draft', version: 1 },
    homeFilter: '',
    sectionsCollapsed: { bots: false, sessions: false, groups: false, done: true },
    newChat: { open: false, step: 'compose', targetKind: 'bot', targetBot: 'default', groupName: '', groupMembers: [], selectedProjectId: '' },
    settings: { open: false, section: 'general' },
    settingsSnapshot: { gatewayUrl: '', gatewayConnected: true, botManagement: {} },
    settingsActions: {},
    inspector: { tab: 'files', items: [], readerOpen: false, readerItem: null, files: [], diffs: [], members: [], memories: [] },
  };
  const noop = () => {};
  const actions = {
    onSetPane: noop,
    onSelectSession: noop,
    onSelectBot: noop,
    onSelectGroup: noop,
    onOpenNewChat: noop,
    onCloseNewChat: noop,
    onSetNewChatStep: noop,
    onSelectNewChatBot: noop,
    onSetNewChatGroupName: noop,
    onSetNewChatGroupMembers: noop,
    onSelectNewChatProject: noop,
    onSubmitNewChat: noop,
    onSendMessage: noop,
    onInterruptTurn: noop,
    onSelectModel: noop,
    onOpenSettings: noop,
    onCloseSettings: noop,
    onSelectSettingsSection: noop,
    onOpenInspector: noop,
    onCloseInspector: noop,
    onSelectInspectorTab: noop,
    onOpenInspectorItem: noop,
    onCloseInspectorReader: noop,
    onCopyText: noop,
    onComposerDraftChange: noop,
    onSelectComposerSlashItem: noop,
    onSelectComposerMentionItem: noop,
    onRemoveComposerBadge: noop,
    onDismissComposerPoppers: noop,
    settingsActions: {},
  };

  const convMounted = driver.mount(() =>
    React.createElement(MobileConversationScreen, {
      gatewayConnected: true,
      activeFocus: { type: 'session', sessionId: 's1' },
      activeBotDisplayName: 'Default',
      dockNotice: 'Usage: 42 tokens',
      isStreaming: false,
      selectedModel: 'gpt-4o-mini',
      availableModels: ['gpt-4o-mini'],
      modelDetails: [],
      attachments: [],
      sideAgentCapsules: [],
      slashItems: snapshot.slashItems,
      slashPopperOpen: true,
      mentionItems: snapshot.mentionItems,
      mentionPopperOpen: false,
      composerBadges: snapshot.composerBadges,
      composerDraftOverride: snapshot.composerDraftOverride,
      onSendMessage: noop,
      onSelectModel: noop,
      onComposerDraftChange: noop,
      onSelectComposerSlashItem: noop,
      onSelectComposerMentionItem: noop,
      onRemoveComposerBadge: noop,
      onDismissComposerPoppers: noop,
    }),
  );
  const noticeEl = findByTestId(convMounted.tree, 'mobile-stage-notice');
  assert.ok(noticeEl, 'mobile-stage-notice data-testid must render on dockNotice');
  const composerEl = findAll(convMounted.tree, (n) => n?.type === MobileMorphingComposer)[0];
  assert.equal(composerEl.props.slashPopperOpen, true);
  assert.equal(composerEl.props.badges.length, 1);
  assert.equal(composerEl.props.draftOverride.version, 1);
  convMounted.unmount();

  const shellDriver = createHookDriver({}, {
    shallowComponents: [
      MobileConversationScreen,
      MobileHomeScreen,
      MobileInspectorScreen,
      MobileSettingsPage,
      MobileNewChatSheet,
      MobileBotSubpagePanel,
      MobileBotHubScreen,
      MobileBotWizardSheet,
      MobileSubagentSheet,
    ],
  });
  const shellMounted = shellDriver.mount(() =>
    React.createElement(MobileWorkspaceShell, {
      snapshot,
      actions,
    }),
  );
  const convInShell = findAll(shellMounted.tree, (n) => n?.type === MobileConversationScreen)[0];
  assert.ok(convInShell);
  assert.equal(convInShell.props.slashPopperOpen, true);
  assert.equal(convInShell.props.composerBadges.length, 1);
  assert.equal(convInShell.props.onComposerDraftChange, noop);
  shellMounted.unmount();
});
