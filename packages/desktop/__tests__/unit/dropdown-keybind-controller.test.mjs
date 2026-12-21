import test from 'node:test';
import assert from 'node:assert/strict';

import { createDropdownKeybindController } from '../../dist/renderer/dropdownKeybindController.mjs';

test('DropdownKeybindController - 模型下拉与全局热键领域纯行为测试', async (t) => {
  function createHarness() {
    const state = {
      modelSearchQuery: 'claude',
      modelMenuOpen: true,
      selectedModel: 'anthropic/claude-3-opus',
      currentProvider: 'anthropic',
      availableModels: ['anthropic/claude-3-opus'],
      favoriteModels: [],
      recentModels: [],
      collapsedProviders: [],
      reasoningLevel: 'default',
      approvalMode: 'manual',
      isStreaming: false,
      leftRailCollapsed: false,
      inspectorCollapsed: false,
      isSettingsOpen: false,
      settingsSection: 'general',
    };

    let lastDock = {
      modelSearchQuery: 'claude',
      selectedModel: 'anthropic/claude-3-opus',
    };

    const sideEffects = {
      renders: 0,
      switchedModel: null,
      switchedReasoning: null,
      ensuredSection: null,
      escapedModal: false,
      enteredModal: false,
      settingsExit: 0,
    };

    const controller = createDropdownKeybindController({
      getState: () => state,
      render: () => {
        sideEffects.renders += 1;
      },
      switchModel: async (model, provider) => {
        sideEffects.switchedModel = { model, provider };
      },
      switchReasoning: async (level) => {
        sideEffects.switchedReasoning = level;
      },
      modalInteractionController: {
        handleGlobalEscape: () => sideEffects.escapedModal,
        handleGlobalEnter: () => sideEffects.enteredModal,
        closeContextMenuIfClickedOutside: () => {},
      },
      ensureSettingsSectionData: (sec) => {
        sideEffects.ensuredSection = sec;
      },
      // 关闭设置页的唯一出口：测试只观察它是否被调用，不复制脏稿判定。
      requestSettingsExit: () => {
        sideEffects.settingsExit += 1;
      },
      getLastInputDockSnapshot: () => lastDock,
      setLastInputDockSnapshot: (snapshot) => {
        lastDock = snapshot;
      },
    });

    /** 绑定全局 keydown 并取回 handler；每个用例独立绑定，避免用例间串味。 */
    const bindGlobalKeyHandler = () => {
      let handler = null;
      controller.setupGlobalKeybinds({
        addEventListener: (type, fn) => {
          if (type === 'keydown') handler = fn;
        },
        removeEventListener: () => {},
      });
      return handler;
    };

    return { state, controller, sideEffects, getLastDock: () => lastDock, bindGlobalKeyHandler };
  }

  await t.test('1. pickReasoningLevel 校验白名单并分发合法思考等级', () => {
    const { controller, sideEffects } = createHarness();
    const fakeInvalidItem = {
      getAttribute: () => 'invalid-level',
    };
    controller.pickReasoningLevel(fakeInvalidItem);
    assert.equal(sideEffects.switchedReasoning, null);

    const fakeValidItem = {
      getAttribute: () => 'high',
    };
    controller.pickReasoningLevel(fakeValidItem);
    assert.equal(sideEffects.switchedReasoning, 'high');
    controller.pickReasoningLevel({ getAttribute: () => 'medium' });
    assert.equal(sideEffects.switchedReasoning, 'medium');
  });

  await t.test('2. resetModelSearchOnOpen 清空搜索词并同步 inputDock 快照', () => {
    const { state, controller, getLastDock } = createHarness();
    assert.equal(state.modelSearchQuery, 'claude');

    controller.resetModelSearchOnOpen();
    assert.equal(state.modelSearchQuery, '');
    assert.equal(getLastDock().modelSearchQuery, '');
  });

  await t.test('3. closeModelMenu 关闭下拉状态并触发 render', () => {
    const { state, controller, sideEffects } = createHarness();
    assert.equal(state.modelMenuOpen, true);

    controller.closeModelMenu();
    assert.equal(state.modelMenuOpen, false);
    assert.ok(sideEffects.renders >= 1);
  });

  await t.test('4. setupGlobalKeybinds 快捷键分发逻辑', () => {
    const { state, controller, sideEffects } = createHarness();

    const listeners = [];
    const mockWindow = {
      addEventListener: (type, handler) => {
        listeners.push({ type, handler });
      },
      removeEventListener: () => {},
    };

    const cleanup = controller.setupGlobalKeybinds(mockWindow);
    assert.equal(listeners.length, 1);
    const keyHandler = listeners[0].handler;

    // Ctrl + B -> toggle leftRailCollapsed
    state.leftRailCollapsed = false;
    let prevented = false;
    keyHandler({ ctrlKey: true, key: 'b', preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(state.leftRailCollapsed, true);

    // Ctrl + \ -> toggle inspectorCollapsed
    state.inspectorCollapsed = false;
    prevented = false;
    keyHandler({ ctrlKey: true, key: '\\', preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(state.inspectorCollapsed, true);

    // Ctrl + , -> toggle isSettingsOpen
    state.isSettingsOpen = false;
    prevented = false;
    keyHandler({ ctrlKey: true, key: ',', preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(state.isSettingsOpen, true);
    assert.equal(sideEffects.ensuredSection, 'general');

    // Escape -> closeModelMenu
    state.modelMenuOpen = true;
    state.isSettingsOpen = false;
    keyHandler({ key: 'Escape' });
    assert.equal(state.modelMenuOpen, false);

    cleanup();
  });

  await t.test('5. dispose 释放定时器与事件清理', () => {
    const { controller } = createHarness();
    assert.doesNotThrow(() => {
      controller.dispose();
    });
  });

  await t.test('6. Esc 已被弹窗层消费时全局必须早退（一次 Esc 只关一层）', () => {
    const { state, controller, sideEffects, bindGlobalKeyHandler } = createHarness();
    const keyHandler = bindGlobalKeyHandler();
    state.isSettingsOpen = true;

    keyHandler({ key: 'Escape', defaultPrevented: true });

    assert.equal(sideEffects.settingsExit, 0, 'Radix 已消费的 Esc 不得再触发设置页离场');
    assert.equal(state.isSettingsOpen, true, '设置页必须保持打开，只关掉最上层弹窗');
  });

  await t.test('7. Esc 未被消费时关闭设置页必须走脏稿出口，不得直接改状态', () => {
    const { state, controller, sideEffects, bindGlobalKeyHandler } = createHarness();
    const keyHandler = bindGlobalKeyHandler();
    state.isSettingsOpen = true;

    keyHandler({ key: 'Escape', defaultPrevented: false });

    assert.equal(sideEffects.settingsExit, 1, '关闭设置页必须经过 requestSettingsExit（脏稿拦截）');
    assert.equal(state.isSettingsOpen, true, '全局监听不得直接置 false，最终状态由出口裁决');
  });

  await t.test('8. Ctrl/Cmd+, 的关闭方向同样走脏稿出口', () => {
    const { state, controller, sideEffects, bindGlobalKeyHandler } = createHarness();
    const keyHandler = bindGlobalKeyHandler();
    state.isSettingsOpen = true;

    keyHandler({ ctrlKey: true, key: ',', preventDefault: () => {} });

    assert.equal(sideEffects.settingsExit, 1, '快捷键关闭不得绕过脏稿拦截');
    assert.equal(state.isSettingsOpen, true);
  });

  await t.test('9. Ctrl/Cmd+, 的打开方向直接置真并装载分区', () => {
    const { state, controller, sideEffects, bindGlobalKeyHandler } = createHarness();
    const keyHandler = bindGlobalKeyHandler();
    state.isSettingsOpen = false;

    keyHandler({ ctrlKey: true, key: ',', preventDefault: () => {} });

    assert.equal(state.isSettingsOpen, true);
    assert.equal(sideEffects.ensuredSection, 'general');
    assert.equal(sideEffects.settingsExit, 0, '打开方向不得触发离场出口');
  });

  await t.test('10. ConfirmModal 覆盖设置页时 Esc 优先关闭 ConfirmModal，不带走底层设置页', () => {
    const { state, sideEffects, bindGlobalKeyHandler } = createHarness();
    const keyHandler = bindGlobalKeyHandler();
    state.isSettingsOpen = true;
    state.confirmModal = { title: 'Confirm', message: 'Are you sure?' };
    sideEffects.escapedModal = true;
    let prevented = false;

    keyHandler({
      key: 'Escape',
      defaultPrevented: true,
      preventDefault: () => { prevented = true; },
    });

    assert.equal(prevented, true, 'ConfirmModal 拦截 Esc 时必须 preventDefault 防止底层弹窗联动');
    assert.equal(sideEffects.settingsExit, 0, 'ConfirmModal 在顶层时不得触发设置页离场');
    assert.equal(state.isSettingsOpen, true);
  });

  await t.test('11. bindModelDropdownEvents 挂载 48px 思考深度推拉区、视图胶囊、分组折叠、键盘与外部点击释放', async () => {
    const prevDoc = globalThis.document;
    const { state, controller, sideEffects } = createHarness();
    state.favoriteModels = ['anthropic/claude-3-opus'];
    state.recentModels = ['anthropic/claude-3-opus'];
    const levelLabelEl = { textContent: '' };
    const scrollListEl = { innerHTML: '' };
    const docListeners = new Map();
    const createStopsAndTrack = () => {
      const stopListeners = new Map();
      const makeStop = (lvl) => ({
        classList: { toggle() {} },
        getAttribute: (k) => (k === 'data-level' ? lvl : null),
        setAttribute() {},
        addEventListener: (t, fn) => {
          if (t === 'click') stopListeners.set(lvl, fn);
        },
        removeEventListener: (t) => {
          if (t === 'click') stopListeners.delete(lvl);
        },
      });
      const stops = ['none', 'default', 'low', 'high', 'max'].map(makeStop);
      const track = {
        dataset: {},
        classList: { add() {}, remove() {} },
        setAttribute() {},
        addEventListener() {},
        removeEventListener() {},
      };
      const root = {
        getAttribute: (key) => key === 'data-track-style' ? 'solid' : null,
        querySelector: (sel) => (sel === '.reasoning-scrub__track' ? track : null),
        querySelectorAll: (sel) => (sel === '.reasoning-scrub__stop' ? stops : []),
      };
      return { root, track, stops, stopListeners };
    };
    const scrubberA = createStopsAndTrack();
    const scrubberB = createStopsAndTrack();
    let currentScrubber = scrubberA.root;
    let dropdownContains = false;
    let triggerContains = false;
    const dropdown = { style: { display: 'block' }, contains: () => dropdownContains };
    const triggerEl = { setAttribute() {}, contains: () => triggerContains };
    let optionClicks = 0;
    const optionRow = {
      dataset: { locked: 'false' },
      offsetParent: dropdown,
      getAttribute: (k) => (k === 'data-model' ? 'anthropic/claude-3-opus' : k === 'data-provider' ? 'anthropic' : null),
      click() {
        optionClicks += 1;
        this.onclick?.({ stopPropagation() {} });
      },
      focus() {},
    };
    const groupHeader = {
      getAttribute: (k) => (k === 'data-provider' ? 'anthropic' : null),
    };
    const makeTab = (tab) => {
      const attrs = { 'data-model-tab': tab };
      const classes = new Set();
      return {
        classList: {
          toggle(c, force) {
            if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        },
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        setAttribute: (k, v) => {
          attrs[k] = String(v);
        },
      };
    };
    const tabBtns = ['all', 'fav', 'recent', 'bogus'].map(makeTab);

    globalThis.document = {
      getElementById(id) {
        if (id === 'dock-model-dropdown') return dropdown;
        if (id === 'dock-reasoning-scrubber') return currentScrubber;
        if (id === 'dock-model-selector-btn') return triggerEl;
        if (id === 'model-picker-scroll-list') return scrollListEl;
        return null;
      },
      querySelector(sel) {
        if (sel === '#dock-model-selector-btn .composer-ctrl__level') return levelLabelEl;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.model-option') return [optionRow];
        if (sel === '.model-provider-group-header') return [groupHeader];
        if (sel === '.model-dropdown__tab') return tabBtns;
        return [];
      },
      addEventListener(type, fn) {
        docListeners.set(type, fn);
      },
      removeEventListener() {},
    };

    try {
      controller.setupOutsideClickHandlers(globalThis.document);
      state.modelMenuOpen = true;
      state.reasoningLevel = 'default';
      controller.bindModelDropdownEvents();
      assert.equal(scrubberA.stopListeners.size, 5, '菜单打开时必须挂载 5 档思考推拉事件');
      assert.equal(tabBtns[0].classList.contains('is-active'), true);
      assert.equal(tabBtns[0].getAttribute('aria-selected'), 'true');
      assert.equal(tabBtns[1].getAttribute('aria-selected'), 'false');

      // 再次绑定同一根节点走 setLevel 复用路径
      state.reasoningLevel = 'low';
      controller.bindModelDropdownEvents();
      assert.equal(scrubberA.track.dataset.level, 'low');

      // 点击 max 档触发 switchReasoning 并同步触发按钮文案
      let stopPropCalled = false;
      scrubberA.stopListeners.get('max')?.({ stopPropagation() { stopPropCalled = true; }, currentTarget: scrubberA.stops[4] });
      assert.equal(stopPropCalled, true);
      assert.equal(sideEffects.switchedReasoning, 'max');
      assert.ok(levelLabelEl.textContent.length > 0);

      // pickReasoningLevel 直接同步文案并调用 switchReasoning
      levelLabelEl.textContent = '';
      controller.pickReasoningLevel({ getAttribute: () => 'high' });
      assert.equal(sideEffects.switchedReasoning, 'high');
      assert.ok(levelLabelEl.textContent.length > 0);

      // 视图胶囊切换：fav / recent / all + bogus 忽略 + stopPropagation
      let tabStopped = false;
      tabBtns[1].onclick?.({ stopPropagation() { tabStopped = true; } });
      assert.equal(tabStopped, true);
      assert.equal(tabBtns[1].classList.contains('is-active'), true);
      assert.equal(tabBtns[1].getAttribute('aria-selected'), 'true');
      assert.equal(tabBtns[0].getAttribute('aria-selected'), 'false');
      assert.ok(scrollListEl.innerHTML.includes('Opus'));

      tabBtns[2].onclick?.({ stopPropagation() {} });
      assert.equal(tabBtns[2].classList.contains('is-active'), true);
      assert.equal(tabBtns[1].classList.contains('is-active'), false);

      scrollListEl.innerHTML = 'sentinel';
      tabBtns[3].onclick?.({ stopPropagation() {} });
      assert.equal(scrollListEl.innerHTML, 'sentinel', '未知视图标识不得触发重渲染');
      tabBtns[0].onclick?.({ stopPropagation() {} });
      assert.equal(tabBtns[0].classList.contains('is-active'), true);

      // provider 分组折叠/展开切换并更新列表子树
      scrollListEl.innerHTML = '';
      groupHeader.onclick?.({ stopPropagation() {} });
      assert.deepEqual(state.collapsedProviders, ['anthropic']);
      assert.ok(scrollListEl.innerHTML.length > 0);
      groupHeader.onclick?.({ stopPropagation() {} });
      assert.deepEqual(state.collapsedProviders, []);

      // 替换 scrubber 根节点会先释放旧实例再挂载新实例
      currentScrubber = scrubberB.root;
      controller.bindModelDropdownEvents();
      assert.equal(scrubberA.stopListeners.size, 0);
      assert.equal(scrubberB.stopListeners.size, 5);

      // dropdown 隐藏时 syncReasoningScrubber 必须释放推拉区
      dropdown.style.display = 'none';
      controller.showModelCascade(optionRow);
      assert.equal(scrubberB.stopListeners.size, 0);
      dropdown.style.display = 'block';
      controller.bindModelDropdownEvents();
      assert.equal(scrubberB.stopListeners.size, 5);

      // 外部 pointerdown：点在 dropdown 或 trigger 内保持打开，点在外部关闭并释放推拉区
      const pointerHandler = docListeners.get('pointerdown');
      dropdownContains = true;
      pointerHandler?.({ target: {} });
      assert.equal(state.modelMenuOpen, true);
      assert.equal(scrubberB.stopListeners.size, 5);
      dropdownContains = false;
      triggerContains = true;
      pointerHandler?.({ target: {} });
      assert.equal(state.modelMenuOpen, true);
      triggerContains = false;
      pointerHandler?.({ target: {} });
      assert.equal(state.modelMenuOpen, false);
      assert.equal(dropdown.style.display, 'none');
      assert.equal(scrubberB.stopListeners.size, 0);

      // 重新打开并通过键盘 Space / Enter 与无关键校验
      state.modelMenuOpen = true;
      dropdown.style.display = 'block';
      controller.bindModelDropdownEvents();
      assert.equal(scrubberB.stopListeners.size, 5);
      let prevented = false;
      optionRow.onkeydown?.({ key: 'ArrowDown', preventDefault() { prevented = true; } });
      assert.equal(prevented, true);
      optionRow.onkeydown?.({ key: 'x', preventDefault() {} });
      assert.equal(optionClicks, 0);
      optionRow.onkeydown?.({ key: ' ', preventDefault() {} });
      assert.equal(optionClicks, 1);
      assert.equal(state.modelMenuOpen, false);
      assert.equal(scrubberB.stopListeners.size, 0);

      // Enter 确认 + controller.dispose() 释放活动推拉区
      state.modelMenuOpen = true;
      dropdown.style.display = 'block';
      controller.bindModelDropdownEvents();
      controller.dispose();
      assert.equal(scrubberB.stopListeners.size, 0, 'dispose 必须清理活动中的推拉区');
      state.modelMenuOpen = true;
      dropdown.style.display = 'block';
      controller.bindModelDropdownEvents();
      optionRow.onkeydown?.({ key: 'Enter', preventDefault() {} });
      assert.equal(optionClicks, 2);
      assert.equal(state.modelMenuOpen, false);

      controller.scheduleHideModelCascade();
      controller.cancelHideModelCascade();
      controller.hideModelCascade();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  await t.test('12. Escape 与外部点击关闭 #dock-approval-dropdown 并重置 aria-expanded="false"', () => {
    const prevDoc = globalThis.document;
    const { state, controller, bindGlobalKeyHandler } = createHarness();
    state.modelMenuOpen = false;
    state.isSettingsOpen = false;
    const attrs = { 'aria-expanded': 'true' };
    const approvalDropdown = { style: { display: 'block' }, contains: () => false };
    const approvalBtn = {
      contains: () => false,
      setAttribute: (k, v) => { attrs[k] = v; },
    };
    const docListeners = new Map();
    globalThis.document = {
      getElementById: (id) => {
        if (id === 'dock-approval-dropdown') return approvalDropdown;
        if (id === 'dock-approval-toggle-btn') return approvalBtn;
        return null;
      },
      addEventListener: (type, fn) => docListeners.set(type, fn),
      removeEventListener: (type) => docListeners.delete(type),
    };
    try {
      const keyHandler = bindGlobalKeyHandler();
      let prevented = false;
      keyHandler({ key: 'Escape', preventDefault: () => { prevented = true; } });
      assert.equal(approvalDropdown.style.display, 'none');
      assert.equal(attrs['aria-expanded'], 'false');
      assert.equal(prevented, true);

      // Pressing Escape again when dropdown is already hidden must not preventDefault
      prevented = false;
      keyHandler({ key: 'Escape', preventDefault: () => { prevented = true; } });
      assert.equal(prevented, false);

      // Re-open and test outside mousedown
      approvalDropdown.style.display = 'block';
      attrs['aria-expanded'] = 'true';
      const cleanupOutside = controller.setupOutsideClickHandlers();
      const mousedownHandler = docListeners.get('mousedown');
      mousedownHandler?.({ target: {} });
      assert.equal(approvalDropdown.style.display, 'none');
      assert.equal(attrs['aria-expanded'], 'false');
      cleanupOutside();
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
