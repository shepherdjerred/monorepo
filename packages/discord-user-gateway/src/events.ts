import type {
  GatewayDispatchPayload,
  ShardDisconnectEvent,
  ShardReconnectingEvent,
} from "./protocol.ts";

export type GatewayEventListenerMap = {
  readonly ready: () => void;
  readonly heartbeatAck: () => void;
  readonly raw: (packet: GatewayDispatchPayload) => void;
  readonly shardDisconnect: (event: ShardDisconnectEvent) => void;
  readonly shardReconnecting: (event: ShardReconnectingEvent) => void;
  readonly shardResume: () => void;
  readonly invalidated: () => void;
  readonly error: (error: Error) => void;
};

type ListenerBuckets = {
  [K in keyof GatewayEventListenerMap]: Set<GatewayEventListenerMap[K]>;
};

function createBuckets(): ListenerBuckets {
  return {
    ready: new Set(),
    heartbeatAck: new Set(),
    raw: new Set(),
    shardDisconnect: new Set(),
    shardReconnecting: new Set(),
    shardResume: new Set(),
    invalidated: new Set(),
    error: new Set(),
  };
}

/**
 * Strictly typed, zero-dependency event hub for `DiscordUserGatewayClient`.
 */
export class GatewayEventHub {
  private readonly listeners: ListenerBuckets = createBuckets();
  private readonly onceListeners: ListenerBuckets = createBuckets();

  on<K extends keyof GatewayEventListenerMap>(
    event: K,
    listener: GatewayEventListenerMap[K],
  ): void {
    this.listeners[event].add(listener);
  }

  once<K extends keyof GatewayEventListenerMap>(
    event: K,
    listener: GatewayEventListenerMap[K],
  ): void {
    this.onceListeners[event].add(listener);
  }

  off<K extends keyof GatewayEventListenerMap>(
    event: K,
    listener: GatewayEventListenerMap[K],
  ): void {
    this.listeners[event].delete(listener);
    this.onceListeners[event].delete(listener);
  }

  listenerCount(event: keyof GatewayEventListenerMap): number {
    return this.listeners[event].size + this.onceListeners[event].size;
  }

  emitReady(): void {
    for (const listener of this.snapshot("ready")) listener();
    for (const listener of this.drainOnce("ready")) listener();
  }

  emitHeartbeatAck(): void {
    for (const listener of this.snapshot("heartbeatAck")) listener();
    for (const listener of this.drainOnce("heartbeatAck")) listener();
  }

  emitRaw(packet: GatewayDispatchPayload): void {
    for (const listener of this.snapshot("raw")) listener(packet);
    for (const listener of this.drainOnce("raw")) listener(packet);
  }

  emitShardDisconnect(event: ShardDisconnectEvent): void {
    for (const listener of this.snapshot("shardDisconnect")) listener(event);
    for (const listener of this.drainOnce("shardDisconnect")) listener(event);
  }

  emitShardReconnecting(event: ShardReconnectingEvent): void {
    for (const listener of this.snapshot("shardReconnecting")) listener(event);
    for (const listener of this.drainOnce("shardReconnecting")) listener(event);
  }

  emitShardResume(): void {
    for (const listener of this.snapshot("shardResume")) listener();
    for (const listener of this.drainOnce("shardResume")) listener();
  }

  emitInvalidated(): void {
    for (const listener of this.snapshot("invalidated")) listener();
    for (const listener of this.drainOnce("invalidated")) listener();
  }

  emitError(error: Error): void {
    for (const listener of this.snapshot("error")) listener(error);
    for (const listener of this.drainOnce("error")) listener(error);
  }

  clear(): void {
    for (const set of Object.values(this.listeners)) set.clear();
    for (const set of Object.values(this.onceListeners)) set.clear();
  }

  private snapshot<K extends keyof GatewayEventListenerMap>(
    event: K,
  ): GatewayEventListenerMap[K][] {
    return [...this.listeners[event]];
  }

  private drainOnce<K extends keyof GatewayEventListenerMap>(
    event: K,
  ): GatewayEventListenerMap[K][] {
    const bucket = this.onceListeners[event];
    const items = [...bucket];
    bucket.clear();
    return items;
  }
}
