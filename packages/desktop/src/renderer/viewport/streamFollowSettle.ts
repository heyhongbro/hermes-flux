/**
 * 流式贴底后的布局增长跟随（Stream Follow Settle）
 *
 * 【设计意图 (Why)】
 *   token 写入只保证「写入这一刻」贴底；收口后 React 提交 footer、图片/媒体水合
 *   还会继续撑高文档。没有观察器时，视口停在旧内容底，末行被输入舱安全线遮住。
 *   本模块把「贴底后继续跟随到布局稳定」收成独立状态机，与首屏/会话进入状态机解耦。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 旧实现把下一帧校正挂在无身份的 rAF 上：切会话或读者上翻后，迟到回调仍会写
 *      当前视口，把会话恢复位置或阅读位置拽走。这里每个跟随意图持有一个 serial，
 *      停用即作废，迟到帧绝不写视口。
 *   2. 贴底必须按输入舱安全线对齐，只写几何底会让末行继续被 dock 遮挡。
 *
 * 【约束与规则 (Rules)】
 *   1. 只在收口窗口内布防，超时自动解除，绝不永久抢占视口；
 *   2. 读者上翻 / 会话切换 / 会话进入挂起 / 提示词跳转落定 / 流元素被替换时立即让权，
 *      同步贴底写入与排队帧共用同一判据，结束事件缓冲 flush 也不得抢视口；
 *   3. 布局增长跨帧合并，一帧最多重对齐一次。
 */

export interface StreamFollowSettleHost {
  readonly getStreamElement: () => HTMLElement | null;
  readonly getActiveSessionId: () => string;
  readonly isPromptJumpSettling: () => boolean;
  readonly isSessionEnterPending: () => boolean;
  readonly isReaderReadingHistory?: () => boolean;
  readonly isNearBottom: (stream: HTMLElement) => boolean;
  readonly scrollStreamToContentBottom: (stream: HTMLElement, reservePx: number) => void;
  readonly readBottomReservePx: (stream: HTMLElement) => number;
  readonly runRaf: (callback: () => void) => void;
}

export class StreamFollowSettle {
  /** 收口窗口：覆盖 footer 提交与常见媒体/水合延迟，之后自动让权。 */
  public static readonly SETTLE_MS = 6000;

  private observer: ResizeObserver | null = null;
  private observerTarget: HTMLElement | null = null;
  private targetStream: HTMLElement | null = null;
  private sessionId = '';
  private deadlineMs = 0;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private frameScheduled = false;
  private serial = 0;

  constructor(private readonly host: StreamFollowSettleHost) {}

  /** 立即贴底，并为后续布局增长布防。 */
  public follow(): void {
    if (this.isViewportExclusive()) {
      this.stop();
      return;
    }
    const stream = this.host.getStreamElement();
    if (!stream) return;
    this.host.scrollStreamToContentBottom(stream, this.host.readBottomReservePx(stream));
    if (this.arm(stream)) this.scheduleFrame(this.serial);
  }

  /** 已经贴底后只布防，不重复写视口（渲染路径每帧复用）。 */
  public keepFollowing(): void {
    if (this.isViewportExclusive()) {
      this.stop();
      return;
    }
    const stream = this.host.getStreamElement();
    if (!stream) return;
    this.arm(stream);
  }

  /** 解除跟随（读者上翻 / 切会话 / 会话进入 / 收口超时）。 */
  public stop(): void {
    this.serial += 1;
    this.sessionId = '';
    this.deadlineMs = 0;
    this.frameScheduled = false;
    if (this.releaseTimer !== null) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
    this.observerTarget = null;
    this.targetStream = null;
  }

  /**
   * 视口是否已被其他状态机独占。
   * 【规则】会话进入挂起 / 提示词跳转落定 / 读者回溯期间，跟随不得写视口。
   *   同步写入（follow）与排队帧（reassert）共用这一条判据，避免两处条件各自漂移。
   */
  private isViewportExclusive(): boolean {
    return this.host.isSessionEnterPending()
      || this.host.isPromptJumpSettling()
      || this.host.isReaderReadingHistory?.() === true;
  }

  private arm(stream: HTMLElement): boolean {
    if (this.isViewportExclusive()) return false;
    const sessionId = this.host.getActiveSessionId();
    if (!sessionId) return false;

    this.serial += 1;
    this.frameScheduled = false;
    this.sessionId = sessionId;
    this.deadlineMs = now() + StreamFollowSettle.SETTLE_MS;
    this.targetStream = stream;
    this.observe(stream);
    this.ensureReleaseTimer();
    return true;
  }

  /**
   * 收口窗口到点自释放。
   * 【为什么不能只靠观察器回调 (Why)】若读者上翻后文档不再增长，ResizeObserver 不会回调，
   *   只靠 reassert 里的超时判断会让观察器与画布引用一直挂着。这里用单个定时器兜底，
   *   连续 token 写入只复用同一枚定时器，不在每帧新建定时器。
   */
  private ensureReleaseTimer(): void {
    if (this.releaseTimer !== null) return;
    const remaining = Math.max(0, this.deadlineMs - now());
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      if (!this.sessionId) return;
      if (now() < this.deadlineMs) {
        this.ensureReleaseTimer();
        return;
      }
      this.stop();
    }, remaining + 1);
    unrefIfSupported(this.releaseTimer);
  }

  private observe(stream: HTMLElement): void {
    if (typeof ResizeObserver === 'undefined') return;
    const canvas = typeof stream.querySelector === 'function'
      ? stream.querySelector<HTMLElement>('.conv-canvas')
      : null;
    if (!canvas) return;
    if (!this.observer) {
      this.observer = new ResizeObserver(() => this.scheduleFrame(this.serial));
    }
    if (this.observerTarget !== canvas) {
      this.observer.disconnect();
      this.observer.observe(canvas);
      this.observerTarget = canvas;
    }
  }

  private scheduleFrame(serial: number): void {
    if (this.frameScheduled) return;
    this.frameScheduled = true;
    this.host.runRaf(() => {
      if (serial !== this.serial) return;
      this.frameScheduled = false;
      this.reassert(serial);
    });
  }

  /**
   * 布局增长后的重对齐。
   * 【规则】会话进入挂起 / 跳转落定 / 读者上翻一律先让权；没有读者信号时才退回距离判据，
   *   避免单次数百像素的增长（图片加载）把「仍在底部」误判成「已离开底部」。
   */
  private reassert(serial: number): void {
    if (serial !== this.serial) return;
    if (now() > this.deadlineMs) {
      this.stop();
      return;
    }
    if (this.isViewportExclusive() || this.host.getActiveSessionId() !== this.sessionId) {
      this.stop();
      return;
    }
    const stream = this.host.getStreamElement();
    if (!stream || stream !== this.targetStream) {
      this.stop();
      return;
    }
    if (this.host.isReaderReadingHistory?.() !== false && !this.host.isNearBottom(stream)) {
      this.stop();
      return;
    }
    this.host.scrollStreamToContentBottom(stream, this.host.readBottomReservePx(stream));
  }
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** 浏览器返回 number、Node 返回带 unref 的 Timer；无断言地按能力释放进程句柄。 */
function unrefIfSupported(timer: ReturnType<typeof setTimeout>): void {
  const candidate: unknown = timer;
  if (typeof candidate !== 'object' || candidate === null) return;
  if (!('unref' in candidate)) return;
  const unref = candidate.unref;
  if (typeof unref === 'function') unref.call(candidate);
}
