import {
  GATEWAY_OPCODES,
  RESUMABLE_CLOSE_CODE,
  WS_READY_STATE_OPEN,
  decodeGatewayMessageData,
  type GatewaySocketLike,
  type GatewayWebSocketFactory,
  type GatewayWsBroadcastPayload,
  type ShardDisconnectEvent,
} from "./protocol.ts";

export type HeartbeatControllerHooks = {
  readonly sendHeartbeat: (payload: GatewayWsBroadcastPayload) => void;
  readonly getSequence: () => number | null;
  readonly onZombie: () => void;
  readonly random?: () => number;
};

/**
 * Manages Discord Gateway v9 heartbeat ticks (including initial spec jitter)
 * and detects missed `HEARTBEAT_ACK` frames (zombie connections).
 */
export class GatewayHeartbeatController {
  private readonly hooks: HeartbeatControllerHooks;
  private readonly random: () => number;
  private jitterTimer: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ackPending = false;

  constructor(hooks: HeartbeatControllerHooks) {
    this.hooks = hooks;
    this.random = hooks.random ?? (() => Math.random());
  }

  start(intervalMs: number): void {
    this.stop();
    this.ackPending = false;
    const jitter = Math.min(0.99, Math.max(0.01, this.random()));
    const initialDelayMs = Math.max(1, Math.floor(intervalMs * jitter));
    this.jitterTimer = setTimeout(() => {
      this.jitterTimer = null;
      this.onTick();
      this.timer = setInterval(() => {
        this.onTick();
      }, intervalMs);
    }, initialDelayMs);
  }

  acknowledge(): void {
    this.ackPending = false;
  }

  sendImmediate(): void {
    this.hooks.sendHeartbeat({
      op: GATEWAY_OPCODES.HEARTBEAT,
      d: this.hooks.getSequence(),
    });
  }

  stop(): void {
    if (this.jitterTimer !== null) {
      clearTimeout(this.jitterTimer);
      this.jitterTimer = null;
    }
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.ackPending = false;
  }

  private onTick(): void {
    if (this.ackPending) {
      this.stop();
      this.hooks.onZombie();
      return;
    }
    this.ackPending = true;
    this.hooks.sendHeartbeat({
      op: GATEWAY_OPCODES.HEARTBEAT,
      d: this.hooks.getSequence(),
    });
  }
}

export type SocketSessionHandlers = {
  readonly onMessage: (raw: string) => void;
  readonly onClose: (event: ShardDisconnectEvent) => void;
  readonly onError: (error: Error) => void;
};

/**
 * Wraps a single `GatewaySocketLike` instance with clean listener attachment,
 * JSON sending, and idempotent teardown.
 */
export class GatewaySocketSession {
  private readonly socket: GatewaySocketLike;
  private readonly handleMessage: (event: Event) => void;
  private readonly handleClose: (event: Event) => void;
  private readonly handleError: (event: Event) => void;
  private detached = false;

  constructor(socket: GatewaySocketLike, handlers: SocketSessionHandlers) {
    this.socket = socket;
    this.handleMessage = (event: Event) => {
      if (!(event instanceof MessageEvent)) return;
      const text = decodeGatewayMessageData(event.data);
      if (text !== null) {
        handlers.onMessage(text);
      }
    };
    this.handleClose = (event: Event) => {
      this.detach();
      if (event instanceof CloseEvent) {
        handlers.onClose({
          code: event.code,
          reason: event.reason,
          wasClean: event.wasClean,
        });
      } else {
        handlers.onClose({ code: 1006, reason: "", wasClean: false });
      }
    };
    this.handleError = () => {
      handlers.onError(new Error("Discord gateway WebSocket error"));
    };

    this.socket.addEventListener("message", this.handleMessage);
    this.socket.addEventListener("close", this.handleClose);
    this.socket.addEventListener("error", this.handleError);
  }

  isOpen(): boolean {
    return this.socket.readyState === WS_READY_STATE_OPEN;
  }

  sendJson(payload: GatewayWsBroadcastPayload): boolean {
    if (!this.isOpen()) {
      return false;
    }
    this.socket.send(JSON.stringify(payload));
    return true;
  }

  close(code?: number, reason?: string): void {
    this.detach();
    try {
      this.socket.close(code, reason);
    } catch {
      // Closing an already-closed or never-opened socket is harmless.
    }
  }

  private detach(): void {
    if (this.detached) {
      return;
    }
    this.detached = true;
    this.socket.removeEventListener("message", this.handleMessage);
    this.socket.removeEventListener("close", this.handleClose);
    this.socket.removeEventListener("error", this.handleError);
  }
}

export type GatewayTransportOptions = {
  readonly createWebSocket: GatewayWebSocketFactory;
  readonly reconnectDelayMs: number;
  readonly getSequence: () => number | null;
  readonly onMessage: (raw: string) => void;
  readonly onClose: (event: ShardDisconnectEvent) => void;
  readonly onError: (error: Error) => void;
  readonly onZombie: () => void;
  readonly random?: () => number;
};

/**
 * Owns the active WebSocket session, heartbeat timer, and reconnect timer.
 */
export class GatewayTransport {
  private readonly options: GatewayTransportOptions;
  readonly heartbeat: GatewayHeartbeatController;
  private activeSession: GatewaySocketSession | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: GatewayTransportOptions) {
    this.options = options;
    this.heartbeat = new GatewayHeartbeatController({
      sendHeartbeat: (payload) => {
        this.activeSession?.sendJson(payload);
      },
      getSequence: options.getSequence,
      onZombie: options.onZombie,
      ...(options.random === undefined ? {} : { random: options.random }),
    });
  }

  connect(url: string, headers?: Readonly<Record<string, string>>): void {
    this.closeActiveSession(RESUMABLE_CLOSE_CODE, "Reconnecting");
    this.activeSession = new GatewaySocketSession(
      this.options.createWebSocket(url, headers),
      {
        onMessage: this.options.onMessage,
        onClose: (event) => {
          this.heartbeat.stop();
          this.activeSession = null;
          this.options.onClose(event);
        },
        onError: this.options.onError,
      },
    );
  }

  sendJson(payload: GatewayWsBroadcastPayload): boolean {
    return this.activeSession?.sendJson(payload) ?? false;
  }

  scheduleReconnect(connectFn: () => void): void {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      connectFn();
    }, this.options.reconnectDelayMs);
  }

  stop(code: number, reason: string): void {
    this.clearReconnectTimer();
    this.heartbeat.stop();
    this.closeActiveSession(code, reason);
  }

  closeActiveSession(code: number, reason: string): void {
    const session = this.activeSession;
    this.activeSession = null;
    session?.close(code, reason);
  }

  clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
