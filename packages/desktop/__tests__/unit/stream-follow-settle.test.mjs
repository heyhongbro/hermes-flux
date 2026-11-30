/**
 * 流式跟随的排队帧与布局增长单测（Stream follow settle）
 *
 * 【断言与杀伤力】
 *   1. 排队帧必须带跟随意图身份：切会话、读者上翻后，迟到回调一律不得写视口；
 *   2. 收口后晚到的布局增长（图片/媒体水合）仍要贴底，末行完整落在输入舱安全线上方；
 *   3. 普通短会话里读者上翻再手动回底，宿主清掉回溯标记后新的 token 必须恢复跟随；
 *   4. 收口窗口超时、会话进入挂起、流元素被替换、无读者信号时的距离判据都要让权；
 *   5. 会话进入挂起与提示词跳转落定期间，结束事件缓冲 flush 的同步贴底写入也必须让权；
 *   6. 已布防的跟随遇到跳转落定，迟到布局增长同样不得写视口。
 *
 * 【为什么必须用排队帧而不是同步 rAF】
 *   真实故障是「token 已贴底，切会话/上翻发生在下一帧之前，旧回调仍写当前视口」。
 *   同步 rAF 会让这一帧在测试里立即执行，迟到回调根本不存在，回归恒绿。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { StreamViewportManager } from '../../dist/renderer/viewport/streamViewportManager.mjs';

const SCROLL_HEIGHT = 'scrollHeight';

function installGetComputedStyle(t, reservePx) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  Object.defineProperty(globalThis, 'getComputedStyle', {
    value: () => ({ paddingBottom: `${reservePx}px` }),
    configurable: true,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous);
    else delete globalThis.getComputedStyle;
  });
}

function installResizeObserver(t) {
  const instances = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      this.disconnected = false;
      instances.push(this);
    }
    observe(target) { this.targets.push(target); this.disconnected = false; }
    disconnect() { this.disconnected = true; this.targets = []; }
    fire() { this.callback([]); }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { value: FakeResizeObserver, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous);
    else delete globalThis.ResizeObserver;
  });
  return instances;
}

function installNoResizeObserver(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  delete globalThis.ResizeObserver;
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous);
  });
}

/**
 * 视口桩：`reserve` 是输入舱占用的底部安全线，最后一行底边固定在 `height - reserve`。
 * 按钮写入与外部移动分离，才能判定“旧回调是否真的写了视口”。
 */
function makeStream({ height, clientHeight, reserve = 0, withCanvas = true }) {
  const box = { height, top: Math.max(0, height - clientHeight) };
  const writes = [];
  const canvas = { getBoundingClientRect: () => ({ top: 0, bottom: box.height }) };
  const el = {
    clientHeight,
    style: { setProperty: () => {}, removeProperty: () => {}, getPropertyValue: () => '' },
    getBoundingClientRect: () => ({ top: 0, bottom: clientHeight }),
  };
  if (withCanvas) el.querySelector = (selector) => (selector === '.conv-canvas' ? canvas : null);
  Object.defineProperty(el, SCROLL_HEIGHT, { get: () => box.height });
  Object.defineProperty(el, 'scrollTop', {
    get: () => box.top,
    set: (value) => {
      const max = Math.max(0, box.height - clientHeight);
      box.top = Math.max(0, Math.min(value, max));
      writes.push(box.top);
    },
  });
  return {
    el,
    canvas,
    writes,
    setHeight: (next) => { box.height = next; },
    moveTo: (next) => {
      const max = Math.max(0, box.height - clientHeight);
      box.top = Math.max(0, Math.min(next, max));
    },
    getScrollTop: () => box.top,
    lastRowBottomInViewport: () => box.height - reserve - box.top,
  };
}

function makeHost(stream, options = {}) {
  let activeSessionId = options.sessionId ?? 'sess-follow';
  let readerReadingHistory = false;
  let promptJumpSettling = options.promptJumpSettling ?? false;
  const frames = [];
  const programmatic = [];
  const host = {
    getStreamElement: () => stream.el,
    getVirtualWindowElement: () => null,
    getActiveSessionId: () => activeSessionId,
    getPresenceLayout: () => 'dock',
    isPromptJumpSettling: () => promptJumpSettling,
    getMessageWindowEnd: () => 10,
    getTotalMessages: () => 10,
    getMessageWindowStart: () => 0,
    getAverageRowHeightPx: () => 96,
    layoutSignature: () => 'sig',
    markProgrammaticScroll: (el) => programmatic.push(el),
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    isReaderReadingHistory: options.readerSignal
      ? options.readerSignal
      : () => readerReadingHistory,
    flushFrames: () => {
      const batch = frames.splice(0);
      for (const cb of batch) cb();
    },
    pendingFrames: () => frames.length,
    _setSession: (id) => { activeSessionId = id; },
    _setReaderReadingHistory: (value) => { readerReadingHistory = value; },
    _setPromptJumpSettling: (value) => { promptJumpSettling = value; },
    _programmatic: programmatic,
  };
  return host;
}

function makeNullStreamHost() {
  const frames = [];
  return {
    getStreamElement: () => null,
    getVirtualWindowElement: () => null,
    getActiveSessionId: () => 'sess-follow',
    getPresenceLayout: () => 'dock',
    isPromptJumpSettling: () => false,
    getMessageWindowEnd: () => 10,
    getTotalMessages: () => 10,
    getMessageWindowStart: () => 0,
    getAverageRowHeightPx: () => 96,
    layoutSignature: () => 'sig',
    markProgrammaticScroll: () => {},
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    isReaderReadingHistory: () => false,
    flushFrames: () => { frames.splice(0).forEach((cb) => cb()); },
    pendingFrames: () => frames.length,
  };
}

test('流式跟随：排队帧在切会话与读者上翻后都必须静默作废', async (t) => {
  installGetComputedStyle(t, 0);
  const observers = installResizeObserver(t);

  await t.test('1. 切会话：旧排队帧不得写新会话视口', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);

    manager.followStreamToBottom('token flush');
    assert.equal(stream.getScrollTop(), 300, '贴底语义必须保留');
    assert.equal(host.pendingFrames(), 1, '跟随必须只排队一帧下一帧校正');

    // 新会话先停在恢复起点，随后才由会话进入计划抬到目标位置
    stream.moveTo(0);
    const writesBefore = stream.writes.length;
    host._setSession('sess-other');
    manager.beginSessionEnter('sess-other');
    host.flushFrames();

    assert.equal(stream.writes.length, writesBefore, '切会话后旧排队帧必须 no-op');
    assert.equal(stream.getScrollTop(), 0, '旧回调不得把新会话拽到旧会话底部');
    assert.equal(observers.at(-1).disconnected, true, '切会话必须解除布局观察');
  });

  await t.test('2. 读者上翻：旧排队帧不得拽回底部', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);

    manager.followStreamToBottom('token flush');
    stream.moveTo(120);
    host._setReaderReadingHistory(true);
    const writesBefore = stream.writes.length;

    host.flushFrames();

    assert.equal(stream.writes.length, writesBefore, '读者上翻后旧回调不得产生任何写入');
    assert.equal(stream.getScrollTop(), 120, '阅读位置必须原地不动');
  });

  await t.test('3. 停止后再跟随：旧帧不得干扰新一轮跟随', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);

    manager.followStreamToBottom('token flush');
    manager.stopStreamFollow();
    manager.stopStreamFollow();
    stream.moveTo(0);
    manager.followStreamToBottom('token flush');
    const writesBeforeOldFrame = stream.writes.length;

    // 只有新一轮的排队帧允许执行：旧帧必须按 serial 作废
    host.flushFrames();
    assert.equal(stream.getScrollTop(), 300, '新一轮跟随必须正常贴底');
    assert.ok(stream.writes.length >= writesBeforeOldFrame, '新跟随帧必须真正对齐');
  });
});

test('流式跟随：晚到布局增长后最后一行完整落在输入舱安全线上方', async (t) => {
  installGetComputedStyle(t, 160);
  const observers = installResizeObserver(t);

  const stream = makeStream({ height: 1000, clientHeight: 600, reserve: 160 });
  const host = makeHost(stream);
  const manager = new StreamViewportManager(host);

  manager.followStreamToBottom('token flush');
  host.flushFrames();
  assert.equal(stream.getScrollTop(), 400);

  // 连续 token 写入只复用观察器，不得反复 disconnect/observe 触发额外布局
  manager.followStreamToBottom('token flush');
  assert.equal(observers.length, 1, '连续跟随不得重建观察器');
  assert.equal(observers[0].disconnected, false, '连续跟随不得断开在用的观察器');
  assert.equal(observers[0].targets[0], stream.canvas, '观察目标必须保持为同一个画布');
  host.flushFrames();

  // 收口后图片水合：文档再长高 300px，两次观察回调只能合并成一帧
  stream.setHeight(1300);
  observers.at(-1).fire();
  observers.at(-1).fire();
  assert.equal(host.pendingFrames(), 1, '布局增长必须跨帧合并，一帧最多重对齐一次');
  host.flushFrames();

  assert.equal(stream.getScrollTop(), 700, '增长后必须继续贴到新底');
  const lastRowBottom = stream.lastRowBottomInViewport();
  assert.ok(
    lastRowBottom <= 600 - 160 + 2,
    `最后一行必须完整可见（底边 ${lastRowBottom} 不得越过安全线 ${600 - 160}）`,
  );
  assert.ok(
    lastRowBottom >= 600 - 160 - 2,
    `贴底后最后一行应落在安全线上（底边 ${lastRowBottom}）`,
  );
  assert.equal(observers.at(-1).disconnected, false, '收口窗口内必须继续观察增长');
});

test('流式跟随：普通短会话上翻后手动回底恢复跟随', async (t) => {
  installGetComputedStyle(t, 0);
  const observers = installResizeObserver(t);

  // 宿主信号与真实接线同形：回溯标记属于当前会话即为 true；
  // conversationStreamController 在读者手动回底时清空标记。
  let readerScrolledSessionId = '';
  const stream = makeStream({ height: 800, clientHeight: 600 });
  const host = makeHost(stream, {
    sessionId: 'sess-short',
    readerSignal: () => readerScrolledSessionId === 'sess-short',
  });
  const manager = new StreamViewportManager(host);

  manager.followStreamToBottom('token flush');
  assert.equal(stream.getScrollTop(), 200);

  readerScrolledSessionId = 'sess-short';
  stream.moveTo(80);
  stream.setHeight(900);
  observers.at(-1).fire();
  host.flushFrames();
  assert.equal(stream.getScrollTop(), 80, '上翻期间布局增长不得拽回底部');

  // 读者手动滚回底部：控制器检测到物理贴底后清空回溯标记
  stream.moveTo(300);
  readerScrolledSessionId = '';
  manager.followStreamToBottom('token flush');
  stream.setHeight(1000);
  observers.at(-1).fire();
  host.flushFrames();

  assert.equal(stream.getScrollTop(), 400, '回底后新的布局增长必须恢复跟随');
});

test('流式跟随：让权边界（会话进入、跳转落定、元素替换、无信号、超时）', async (t) => {
  installGetComputedStyle(t, 0);
  const observers = installResizeObserver(t);

  await t.test('1. 会话进入挂起时不布防', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);
    manager.beginSessionEnter('sess-enter');
    manager.followStreamToBottom('token flush');
    assert.equal(host.pendingFrames(), 0, '挂起会话进入期间不得排队抢视口');
    assert.deepEqual(stream.writes, [], '挂起期间连同步贴底写入也必须让权（结束事件缓冲 flush 会走这里）');

    manager.cancelSessionEnter();
    manager.followStreamToBottom('token flush');
    assert.equal(host.pendingFrames(), 1, '取消进入后必须恢复下一帧校正');
  });

  await t.test('2. 提示词跳转落定时不布防', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream, { promptJumpSettling: true });
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    assert.equal(host.pendingFrames(), 0, '跳转落定期不得排队抢视口');
    assert.deepEqual(stream.writes, [], '跳转落定期连同步贴底写入也必须让权（结束事件缓冲 flush 会走这里）');
  });

  await t.test('3. 流元素被替换后旧跟随让权', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');

    const replacement = makeStream({ height: 1400, clientHeight: 600 });
    host.getStreamElement = () => replacement.el;
    const replacementWrites = replacement.writes.length;
    host.flushFrames();

    assert.equal(replacement.writes.length, replacementWrites, '旧跟随不得写新元素');
  });

  await t.test('4. 无读者信号且已离开底部时退回距离判据', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    delete host.isReaderReadingHistory;
    const manager = new StreamViewportManager(host);

    manager.followStreamToBottom('token flush');
    host.flushFrames();
    stream.moveTo(0);
    stream.setHeight(1400);
    observers.at(-1).fire();
    const writesBefore = stream.writes.length;
    host.flushFrames();

    assert.equal(stream.writes.length, writesBefore, '无信号时必须按距离判据让权');
  });

  await t.test('5. 收口窗口超时后自释放观察器，不依赖后续布局回调', (t5) => {
    t5.mock.timers.enable({ apis: ['setTimeout'] });
    t5.after(() => t5.mock.timers.reset());

    const realPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    let fakeNow = 1000;
    Object.defineProperty(globalThis, 'performance', {
      value: { now: () => fakeNow },
      configurable: true,
    });
    t5.after(() => {
      if (realPerformance) Object.defineProperty(globalThis, 'performance', realPerformance);
    });

    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    host.flushFrames();
    const observer = observers.at(-1);
    assert.equal(observer.disconnected, false, '收口窗口内必须保持观察');

    fakeNow = 1000 + 6001;
    const writesBefore = stream.writes.length;
    t5.mock.timers.tick(6002);

    assert.equal(observer.disconnected, true, '到点必须主动解除观察器，不能靠下一次布局回调');
    assert.equal(stream.writes.length, writesBefore, '自释放不得写视口');

    stream.setHeight(1600);
    observer.fire();
    host.flushFrames();
    assert.equal(stream.writes.length, writesBefore, '解除后布局增长必须 no-op');
  });

  await t.test('6. 连续 token 写入延长收口窗口时定时器顺延，不提前释放', (t6) => {
    t6.mock.timers.enable({ apis: ['setTimeout'] });
    t6.after(() => t6.mock.timers.reset());

    const realPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    let fakeNow = 1000;
    Object.defineProperty(globalThis, 'performance', {
      value: { now: () => fakeNow },
      configurable: true,
    });
    t6.after(() => {
      if (realPerformance) Object.defineProperty(globalThis, 'performance', realPerformance);
    });

    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    host.flushFrames();
    const observer = observers.at(-1);

    fakeNow = 3000;
    manager.followStreamToBottom('token flush');
    host.flushFrames();

    fakeNow = 7002;
    t6.mock.timers.tick(6002);
    assert.equal(observer.disconnected, false, '窗口被延长时不得提前释放');

    fakeNow = 9002;
    t6.mock.timers.tick(2000);
    assert.equal(observer.disconnected, true, '延长后的窗口到点仍必须释放');
  });
});

test('流式跟随：已布防的跟随遇到提示词跳转必须立即让权', async (t) => {
  installGetComputedStyle(t, 0);
  const observers = installResizeObserver(t);

  const stream = makeStream({ height: 900, clientHeight: 600 });
  const host = makeHost(stream);
  const manager = new StreamViewportManager(host);

  manager.followStreamToBottom('token flush');
  host.flushFrames();
  assert.equal(stream.getScrollTop(), 300);

  // 跳转在收口窗口内开始：迟到的布局增长不得把视口从跳转目标拽回底部
  host._setPromptJumpSettling(true);
  stream.moveTo(120);
  stream.setHeight(1400);
  const writesBefore = stream.writes.length;
  observers.at(-1).fire();
  host.flushFrames();

  assert.equal(stream.writes.length, writesBefore, '跳转落定后已布防跟随不得再写视口');
  assert.equal(stream.getScrollTop(), 120, '跳转目标位置必须原地不动');
  assert.equal(observers.at(-1).disconnected, true, '跳转落定后必须解除布局观察');
});

test('流式跟随：无流元素、无会话、无观察器与内容不足一屏都保持安全 no-op', async (t) => {
  installGetComputedStyle(t, 0);

  await t.test('1. 无流元素时不排队', () => {
    const host = makeNullStreamHost();
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    assert.equal(host.pendingFrames(), 0);
  });

  await t.test('2. 无会话 ID 时立即贴底但不布防', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream, { sessionId: '' });
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    assert.equal(stream.getScrollTop(), 300);
    assert.equal(host.pendingFrames(), 0);
  });

  await t.test('3. 环境无 ResizeObserver 时仍做下一帧校正', (t2) => {
    installNoResizeObserver(t2);
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    assert.equal(host.pendingFrames(), 1);
    host.flushFrames();
    assert.equal(stream.getScrollTop(), 300);
  });

  await t.test('4. 画布缺失时仍做下一帧校正', () => {
    const stream = makeStream({ height: 900, clientHeight: 600, withCanvas: false });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    assert.equal(host.pendingFrames(), 1);
    host.flushFrames();
    assert.equal(stream.getScrollTop(), 300);
  });

  await t.test('5. 读者上翻时新的 follow 直接让权', () => {
    const stream = makeStream({ height: 900, clientHeight: 600 });
    const host = makeHost(stream);
    host._setReaderReadingHistory(true);
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    assert.deepEqual(stream.writes, [], '读者阅读历史时不得贴底');
    assert.equal(host.pendingFrames(), 0);
  });

  await t.test('6. 内容不足一屏时不写视口', () => {
    const stream = makeStream({ height: 400, clientHeight: 600 });
    const host = makeHost(stream);
    const manager = new StreamViewportManager(host);
    manager.followStreamToBottom('token flush');
    host.flushFrames();
    assert.deepEqual(stream.writes, [], '内容不足一屏不得写 scrollTop');
  });
});
