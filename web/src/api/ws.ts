import { replaceInApp, withBasePath } from '../utils/url';

type WsHandler = (data: any) => void;

/** 断线原因（随 disconnected / unavailable 事件一起下发，UI 用来决定提示措辞） */
export type WsFailureInfo = {
  /** 连续失败次数（成功 open 后归零） */
  attempts: number;
  /** 最后一次 close 的 code（浏览器不给握手 HTTP 状态码时是 1006） */
  code: number | null;
  /**
   * 本次尝试是否「像被服务端拒绝」：从未 open 且存活 <1500ms。
   * 浏览器 WebSocket 拿不到握手阶段的 401/403，只能靠这个信号间接判断 ——
   * 只用于抬高退避（别 6 次/分钟刷屏），不用于判定是否故障。
   */
  rejected: boolean;
  /** 本次会话里是否成功连上过（区分「从来没通」与「通着通着断了」） */
  everOpened: boolean;
};

/**
 * 从「第一次失败」起多久仍连不上就认定实时通道不可用。
 *
 * 为什么按时间而不是按次数：一次失败尝试本身的耗时不可控（引擎停机时底座要等
 * 会话桥超时 + TCP 失败，实测单次约 5 秒）。按次数算，3 次就要 15 秒才提示；
 * 按时间算，用户最多等 6 秒。次数只是实现细节，不该决定用户看到提示的时机。
 */
const UNAVAILABLE_AFTER_MS = 6000;
/** 握手挂死（一直 CONNECTING 不 close）的看门狗：超时主动放弃，进入正常故障流程 */
const HANDSHAKE_TIMEOUT_MS = 12000;
/** 未 open 且存活短于这个时长 → 判定为握手被拒 */
const REJECTION_LIFETIME_MS = 1500;
/** 握手被拒时的退避起点（网络抖动仍是 1s） */
const REJECTED_BASE_DELAY_MS = 5000;

class WsManager {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<WsHandler>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1000;
  private maxReconnectDelay = 30000;
  /** 连续失败次数（成功 open 后归零） */
  private consecutiveFailures = 0;
  /** 是否成功连上过（冷启动即失败时，UI 也要能提示） */
  private everOpened = false;
  /** 本次尝试的起始时刻，用来量「存活多久」 */
  private attemptStartedAt = 0;
  /** 本轮故障的起点（首次失败时刻）。成功 open 后清空 */
  private failureSince: number | null = null;
  /** 是否已判定「实时通道不可用」 */
  private unavailable = false;
  /** 握手看门狗 */
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  /** 「故障持续够久 → 升级为 unavailable」的定时器 */
  private unavailableTimer: ReturnType<typeof setTimeout> | null = null;

  connect() {
    if (
      this.ws?.readyState === WebSocket.OPEN ||
      this.ws?.readyState === WebSocket.CONNECTING
    ) {
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${protocol}//${window.location.host}${withBasePath('/ws')}`,
    );
    this.ws = ws;
    this.attemptStartedAt = Date.now();
    let opened = false;

    // 握手挂死兜底：反代卡住时 WebSocket 可能长期停在 CONNECTING，
    // 既不 open 也不 close，onclose 永不触发 → 计数与提示都不会走。
    this.clearHandshakeTimer();
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (!opened && this.ws === ws) ws.close();
    }, HANDSHAKE_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      opened = true;
      this.clearHandshakeTimer();
      this.everOpened = true;
      this.consecutiveFailures = 0;
      this.failureSince = null;
      this.reconnectDelay = 1000;
      this.clearUnavailableState();
      this.emit('connected', {});
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      try {
        const data = JSON.parse(event.data);
        this.emit(data.type, data);
      } catch {}
    };

    ws.onclose = (event: CloseEvent) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearHandshakeTimer();

      const lifetime = this.attemptStartedAt ? Date.now() - this.attemptStartedAt : 0;
      const rejected =
        !opened && this.attemptStartedAt > 0 && lifetime < REJECTION_LIFETIME_MS;

      this.emit('disconnected', {
        attempts: this.consecutiveFailures,
        code: event.code ?? null,
        rejected,
        everOpened: this.everOpened,
      } satisfies WsFailureInfo);

      // 1008 = Policy Violation (backend auth failure), 4001 = custom auth error
      if (event.code === 1008 || event.code === 4001) {
        replaceInApp('/login');
        return;
      }

      this.consecutiveFailures += 1;
      if (this.failureSince === null) this.failureSince = Date.now();
      // 握手被拒（多半是 401/403）：退避起点抬高，但不要因为失败多次就往下调
      if (rejected) {
        this.reconnectDelay = Math.max(this.reconnectDelay, REJECTED_BASE_DELAY_MS);
      }

      this.armUnavailableCheck(rejected, event.code ?? null);
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      // 交给 onclose 统一收口：这里 close 会触发上面的计数与提示逻辑
      ws.close();
    };
  }

  disconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearHandshakeTimer();
    this.clearUnavailableState();
    const ws = this.ws;
    this.ws = null;
    this.consecutiveFailures = 0;
    this.failureSince = null;
    ws?.close();
  }

  /**
   * 手动重试：清掉待执行的重连与故障态、退避归零后立刻重连。
   * 供「实时通道未连接」提示条上的按钮调用。
   */
  retryNow() {
    if (
      this.ws?.readyState === WebSocket.OPEN ||
      this.ws?.readyState === WebSocket.CONNECTING
    ) {
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearHandshakeTimer();
    this.clearUnavailableState();
    this.reconnectDelay = 1000;
    this.consecutiveFailures = 0;
    this.failureSince = null;
    this.attemptStartedAt = 0;
    this.connect();
  }

  isConnected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** 是否已进入「实时通道不可用」状态（故障已持续够久且尚未恢复） */
  isUnavailable() {
    return !this.isConnected() && this.unavailable;
  }

  getFailureCount() {
    return this.consecutiveFailures;
  }

  send(data: object) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  on(type: string, handler: WsHandler) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(handler);
    return () => this.handlers.get(type)?.delete(handler);
  }

  private emit(type: string, data: any) {
    this.handlers.get(type)?.forEach(h => h(data));
  }

  /**
   * 起一个「到点再判定」的定时器：故障持续到 6 秒仍未恢复才升级为 unavailable。
   * 独立于重连尝试，所以即使下一次握手要等很久，提示也会按时出现。
   */
  private armUnavailableCheck(rejected: boolean, code: number | null) {
    if (this.unavailable || this.unavailableTimer) return;
    const elapsed = this.failureSince ? Date.now() - this.failureSince : 0;
    const wait = Math.max(0, UNAVAILABLE_AFTER_MS - elapsed);
    this.unavailableTimer = setTimeout(() => {
      this.unavailableTimer = null;
      if (this.isConnected() || this.unavailable) return;
      this.unavailable = true;
      this.emit('unavailable', {
        attempts: this.consecutiveFailures,
        code,
        rejected,
        everOpened: this.everOpened,
      } satisfies WsFailureInfo);
    }, wait);
  }

  private clearUnavailableState() {
    if (this.unavailableTimer) {
      clearTimeout(this.unavailableTimer);
      this.unavailableTimer = null;
    }
    this.unavailable = false;
  }

  private clearHandshakeTimer() {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
      this.connect();
    }, this.reconnectDelay);
  }

  /** Listen for network status changes to reconnect immediately or pause retries. */
  setupNetworkListeners() {
    window.addEventListener('online', () => {
      // Network restored — reconnect immediately, reset backoff
      if (!this.isConnected()) {
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.reconnectDelay = 1000;
        this.connect();
      }
    });
    window.addEventListener('offline', () => {
      // Network lost — cancel pending reconnect to avoid wasted attempts
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
    });
  }
}

export const wsManager = new WsManager();
wsManager.setupNetworkListeners();
