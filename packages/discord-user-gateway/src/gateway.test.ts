import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordUserGatewayClient } from "./index.ts";
import {
  DEFAULT_GATEWAY_URL,
  GATEWAY_OPCODES,
  WS_READY_STATE_OPEN,
  type GatewayDispatchPayload,
  type GatewaySocketLike,
  type ShardDisconnectEvent,
} from "./protocol.ts";

class FakeWebSocket extends EventTarget implements GatewaySocketLike {
  readyState = WS_READY_STATE_OPEN;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>> | undefined;
  readonly sent: unknown[] = [];
  readonly closeCalls: { code?: number; reason?: string }[] = [];

  constructor(url: string, headers?: Readonly<Record<string, string>>) {
    super();
    this.url = url;
    this.headers = headers;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closeCalls.push({
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    });
  }

  receiveJson(payload: unknown): void {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify(payload),
      }),
    );
  }

  emitClose(code: number, reason = "", wasClean = false): void {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }));
  }

  emitError(): void {
    this.dispatchEvent(new Event("error"));
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function createHarness(reconnectDelayMs = 10) {
  const sockets: FakeWebSocket[] = [];
  const client = new DiscordUserGatewayClient({
    gatewayUrl: DEFAULT_GATEWAY_URL,
    reconnectDelayMs,
    resolveBuildNumber: () => Promise.resolve(700_817),
    random: () => 0.5,
    createWebSocket: (url, headers) => {
      const socket = new FakeWebSocket(url, headers);
      sockets.push(socket);
      return socket;
    },
  });
  return { client, sockets };
}

function completeHandshake(
  socket: FakeWebSocket,
  options: {
    heartbeatInterval?: number;
    sessionId?: string;
    resumeUrl?: string;
    discriminator?: string;
    guildIds?: string[];
  } = {},
): void {
  socket.receiveJson({
    op: GATEWAY_OPCODES.HELLO,
    d: { heartbeat_interval: options.heartbeatInterval ?? 1000 },
  });
  socket.receiveJson({
    op: GATEWAY_OPCODES.DISPATCH,
    s: 1,
    t: "READY",
    d: {
      user: {
        id: "user-123",
        username: "streamer",
        ...(options.discriminator === undefined
          ? {}
          : { discriminator: options.discriminator }),
      },
      session_id: options.sessionId ?? "sess-abc",
      resume_gateway_url: options.resumeUrl ?? "wss://resume.discord.gg",
      guilds: (options.guildIds ?? ["g1", "g2"]).map((id) => ({ id })),
    },
  });
}

describe("DiscordUserGatewayClient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("completes HELLO -> IDENTIFY -> READY and hydrates user + guild cache", async () => {
    const { client, sockets } = createHarness();
    const readySpy = vi.fn();
    client.once("ready", readySpy);

    const loginPromise = client.login("user-token-1");
    await flushMicrotasks();
    expect(sockets).toHaveLength(1);
    const socket = sockets[0]!;
    expect(socket.headers).toMatchObject({
      Origin: "https://discord.com",
    });
    expect(socket.headers?.["User-Agent"]).toContain("Chrome/");

    completeHandshake(socket, { discriminator: "0", guildIds: ["g1", "g2"] });
    const returnedToken = await loginPromise;

    expect(returnedToken).toBe("user-token-1");
    expect(readySpy).toHaveBeenCalledTimes(1);
    expect(socket.sent[0]).toMatchObject({
      op: GATEWAY_OPCODES.IDENTIFY,
      d: {
        token: "user-token-1",
        capabilities: 1_767_421,
        properties: {
          os: "Linux",
          browser: "Chrome",
          client_build_number: 700_817,
          release_channel: "stable",
          is_fast_connect: false,
          gateway_connect_reasons: "AppSkeleton",
        },
        presence: {
          status: "unknown",
          since: 0,
          activities: [],
          afk: false,
        },
        client_state: { guild_versions: {} },
      },
    });
    expect(socket.sent[0]).not.toHaveProperty(
      "d.properties.client_heartbeat_session_id",
    );
    expect(client.token).toBe("user-token-1");
    expect(client.sessionId).toBe("sess-abc");
    expect(client.user).toEqual({
      id: "user-123",
      username: "streamer",
      tag: "streamer",
      mfaEnabled: false,
    });
    expect(client.guildIds()).toEqual(["g1", "g2"]);
    expect(client.guilds.cache.size).toBe(2);
    expect(client.guilds.cache.has("g1")).toBe(true);
    expect([...client.guilds.cache.keys()]).toEqual(["g1", "g2"]);

    client.destroy();
  });

  it("formats legacy discriminators in user.tag", async () => {
    const { client, sockets } = createHarness();
    const loginPromise = client.login("user-token-2");
    await flushMicrotasks();
    completeHandshake(sockets[0]!, { discriminator: "4321" });
    await loginPromise;

    expect(client.user?.tag).toBe("streamer#4321");
    client.destroy();
  });

  it("forwards raw dispatch frames and updates guild membership on GUILD_CREATE/GUILD_DELETE", async () => {
    const { client, sockets } = createHarness();
    const rawEvents: GatewayDispatchPayload[] = [];
    const onRaw = (packet: GatewayDispatchPayload) => {
      rawEvents.push(packet);
    };
    client.on("raw", onRaw);

    const loginPromise = client.login("user-token-3");
    await flushMicrotasks();
    const socket = sockets[0]!;
    completeHandshake(socket, { guildIds: ["g1"] });
    await loginPromise;

    socket.receiveJson({
      op: GATEWAY_OPCODES.DISPATCH,
      s: 2,
      t: "VOICE_STATE_UPDATE",
      d: { user_id: "user-123", session_id: "voice-sess" },
    });
    socket.receiveJson({
      op: GATEWAY_OPCODES.DISPATCH,
      s: 3,
      t: "STREAM_SERVER_UPDATE",
      d: {
        stream_key: "guild:g1:c1:user-123",
        endpoint: "rtc.discord.gg",
        token: "tok",
      },
    });
    socket.receiveJson({
      op: GATEWAY_OPCODES.DISPATCH,
      s: 4,
      t: "GUILD_CREATE",
      d: { id: "g3" },
    });
    socket.receiveJson({
      op: GATEWAY_OPCODES.DISPATCH,
      s: 5,
      t: "GUILD_DELETE",
      d: { id: "g1" },
    });

    expect(rawEvents.map((event) => event.t)).toEqual([
      "READY",
      "VOICE_STATE_UPDATE",
      "STREAM_SERVER_UPDATE",
      "GUILD_CREATE",
      "GUILD_DELETE",
    ]);
    expect(client.guildIds()).toEqual(["g3"]);

    client.off("raw", onRaw);
    socket.receiveJson({
      op: GATEWAY_OPCODES.DISPATCH,
      s: 6,
      t: "VOICE_SERVER_UPDATE",
      d: { guild_id: "g3", endpoint: "e", token: "t" },
    });
    expect(rawEvents).toHaveLength(5);

    client.destroy();
  });

  it("sends opcodes via sendOpcode and ws.broadcast", async () => {
    const { client, sockets } = createHarness();
    const loginPromise = client.login("user-token-4");
    await flushMicrotasks();
    const socket = sockets[0]!;
    completeHandshake(socket);
    await loginPromise;

    client.sendOpcode(GATEWAY_OPCODES.VOICE_STATE_UPDATE, {
      guild_id: "g1",
      channel_id: "c1",
    });
    client.ws.broadcast({
      op: GATEWAY_OPCODES.STREAM_CREATE,
      d: { type: "guild", guild_id: "g1", channel_id: "c1" },
    });
    client.ws.broadcast({
      op: GATEWAY_OPCODES.STREAM_SET_PAUSED,
      d: { stream_key: "guild:g1:c1:user-123", paused: false },
    });
    client.ws.broadcast({
      op: GATEWAY_OPCODES.STREAM_DELETE,
      d: { stream_key: "guild:g1:c1:user-123" },
    });

    expect(socket.sent.slice(1)).toEqual([
      {
        op: GATEWAY_OPCODES.VOICE_STATE_UPDATE,
        d: { guild_id: "g1", channel_id: "c1" },
      },
      {
        op: GATEWAY_OPCODES.STREAM_CREATE,
        d: { type: "guild", guild_id: "g1", channel_id: "c1" },
      },
      {
        op: GATEWAY_OPCODES.STREAM_SET_PAUSED,
        d: { stream_key: "guild:g1:c1:user-123", paused: false },
      },
      {
        op: GATEWAY_OPCODES.STREAM_DELETE,
        d: { stream_key: "guild:g1:c1:user-123" },
      },
    ]);

    client.destroy();
  });
});

describe("DiscordUserGatewayClient resilience & lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("detects missed HEARTBEAT_ACK and reconnects with RESUME (with initial jitter)", async () => {
    vi.useFakeTimers();
    const { client, sockets } = createHarness(50);

    const loginPromise = client.login("user-token-5");
    await flushMicrotasks();
    const firstSocket = sockets[0]!;
    completeHandshake(firstSocket, {
      heartbeatInterval: 100,
      sessionId: "sess-resume-1",
      resumeUrl: "wss://resume-edge.discord.gg",
    });
    await loginPromise;

    // First heartbeat fires after initial jitter (100 * 0.5 = 50ms) -> ACK received
    vi.advanceTimersByTime(50);
    expect(firstSocket.sent.at(-1)).toEqual({
      op: GATEWAY_OPCODES.HEARTBEAT,
      d: 1,
    });
    firstSocket.receiveJson({ op: GATEWAY_OPCODES.HEARTBEAT_ACK, d: null });

    // Second heartbeat fires 100ms later -> NO ACK
    vi.advanceTimersByTime(100);
    expect(firstSocket.sent.at(-1)).toEqual({
      op: GATEWAY_OPCODES.HEARTBEAT,
      d: 1,
    });

    // Third tick detects zombie connection and closes with 4000
    vi.advanceTimersByTime(100);
    expect(firstSocket.closeCalls.at(-1)?.code).toBe(4000);

    // Reconnect timer opens second socket to resume URL
    vi.advanceTimersByTime(50);
    expect(sockets).toHaveLength(2);
    const secondSocket = sockets[1]!;
    expect(secondSocket.url).toBe(
      "wss://resume-edge.discord.gg/?v=9&encoding=json",
    );

    secondSocket.receiveJson({
      op: GATEWAY_OPCODES.HELLO,
      d: { heartbeat_interval: 100 },
    });
    expect(secondSocket.sent[0]).toEqual({
      op: GATEWAY_OPCODES.RESUME,
      d: {
        token: "user-token-5",
        session_id: "sess-resume-1",
        seq: 1,
      },
    });

    client.destroy();
  });

  it("handles RECONNECT (op 7) and external shardDisconnect by resuming", async () => {
    vi.useFakeTimers();
    const { client, sockets } = createHarness(25);
    const disconnects: ShardDisconnectEvent[] = [];
    client.on("shardDisconnect", (event) => {
      disconnects.push(event);
    });

    const loginPromise = client.login("user-token-6");
    await flushMicrotasks();
    completeHandshake(sockets[0]!, { sessionId: "sess-7" });
    await loginPromise;

    // Server sends RECONNECT (op 7)
    sockets[0]!.receiveJson({ op: GATEWAY_OPCODES.RECONNECT, d: null });
    vi.advanceTimersByTime(25);
    expect(sockets).toHaveLength(2);
    sockets[1]!.receiveJson({
      op: GATEWAY_OPCODES.HELLO,
      d: { heartbeat_interval: 1000 },
    });
    expect(sockets[1]!.sent[0]).toMatchObject({
      op: GATEWAY_OPCODES.RESUME,
      d: { session_id: "sess-7" },
    });

    // External network drop (1006)
    sockets[1]!.emitClose(1006, "network drop", false);
    expect(disconnects).toEqual([
      { code: 1006, reason: "network drop", wasClean: false },
    ]);
    vi.advanceTimersByTime(25);
    expect(sockets).toHaveLength(3);
    sockets[2]!.receiveJson({
      op: GATEWAY_OPCODES.HELLO,
      d: { heartbeat_interval: 1000 },
    });
    expect(sockets[2]!.sent[0]).toMatchObject({
      op: GATEWAY_OPCODES.RESUME,
      d: { session_id: "sess-7" },
    });

    client.destroy();
  });

  it("emits invalidated and stops reconnecting on non-resumable INVALID_SESSION", async () => {
    vi.useFakeTimers();
    const { client, sockets } = createHarness(25);
    const invalidatedSpy = vi.fn();
    client.on("invalidated", invalidatedSpy);

    const loginPromise = client.login("user-token-7");
    await flushMicrotasks();
    sockets[0]!.receiveJson({
      op: GATEWAY_OPCODES.HELLO,
      d: { heartbeat_interval: 1000 },
    });
    sockets[0]!.receiveJson({
      op: GATEWAY_OPCODES.INVALID_SESSION,
      d: false,
    });

    await expect(loginPromise).rejects.toThrow("invalidated");
    expect(invalidatedSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(1);
    client.destroy();
  });

  it("emits invalidated and rejects login on non-resumable close code 4003", async () => {
    vi.useFakeTimers();
    const { client, sockets } = createHarness(25);
    const invalidatedSpy = vi.fn();
    client.on("invalidated", invalidatedSpy);

    const loginPromise = client.login("revoked-session-token");
    await flushMicrotasks();
    sockets[0]!.emitClose(4003, "Not authenticated.", false);

    await expect(loginPromise).rejects.toMatchObject({
      name: "DiscordGatewayCloseError",
      code: 4003,
      message: "Discord gateway closed with non-resumable code 4003",
    });
    expect(invalidatedSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(1);
    client.destroy();
  });

  it("emits invalidated and rejects login on non-resumable close code 4004", async () => {
    vi.useFakeTimers();
    const { client, sockets } = createHarness(25);
    const invalidatedSpy = vi.fn();
    client.on("invalidated", invalidatedSpy);

    const loginPromise = client.login("bad-token");
    await flushMicrotasks();
    sockets[0]!.emitClose(4004, "Authentication failed", false);

    await expect(loginPromise).rejects.toMatchObject({
      name: "DiscordGatewayCloseError",
      code: 4004,
      message: "Discord gateway closed with non-resumable code 4004",
    });
    expect(invalidatedSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(1);
    client.destroy();
  });

  it("destroy() is idempotent, rejects pending login, and prevents reconnects", async () => {
    vi.useFakeTimers();
    const { client, sockets } = createHarness(25);

    // Calling destroy before login should never throw
    expect(() => {
      client.destroy();
    }).not.toThrow();

    const loginPromise = client.login("user-token-8");
    await flushMicrotasks();
    client.destroy();
    client.destroy();

    await expect(loginPromise).rejects.toThrow("destroyed");
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(1);
  });

  it("forwards WebSocket error events to error listeners", async () => {
    const { client, sockets } = createHarness();
    const errors: Error[] = [];
    client.on("error", (error) => {
      errors.push(error);
    });

    const loginPromise = client.login("user-token-9");
    await flushMicrotasks();
    sockets[0]!.emitError();
    completeHandshake(sockets[0]!);
    await loginPromise;

    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("WebSocket error");
    client.destroy();
  });

  it("tracks active listener counts across on, once, off, and destroy", () => {
    const { client } = createHarness();
    const rawListener = vi.fn();
    const onceListener = vi.fn();

    expect(client.listenerCount("raw")).toBe(0);
    client.on("raw", rawListener);
    client.once("raw", onceListener);
    expect(client.listenerCount("raw")).toBe(2);

    client.off("raw", rawListener);
    expect(client.listenerCount("raw")).toBe(1);

    client.destroy();
    expect(client.listenerCount("raw")).toBe(0);
  });
});

describe("DiscordUserGatewayClient reconnect observability", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("emits shardReconnecting on zombie heartbeat and shardResume on RESUMED", async () => {
    vi.useFakeTimers();
    const { client, sockets } = createHarness(50);
    const reconnecting: { reason: string; resuming: boolean }[] = [];
    let resumedCount = 0;
    client.on("shardReconnecting", (event) => {
      reconnecting.push(event);
    });
    client.on("shardResume", () => {
      resumedCount += 1;
    });

    const loginPromise = client.login("user-token-obs");
    await flushMicrotasks();
    completeHandshake(sockets[0]!, {
      heartbeatInterval: 100,
      sessionId: "sess-obs-1",
      resumeUrl: "wss://resume-edge.discord.gg",
    });
    await loginPromise;

    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(100);
    expect(reconnecting).toEqual([
      { reason: "Heartbeat ACK timed out", resuming: true },
    ]);

    vi.advanceTimersByTime(50);
    sockets[1]!.receiveJson({
      op: GATEWAY_OPCODES.HELLO,
      d: { heartbeat_interval: 100 },
    });
    sockets[1]!.receiveJson({
      op: GATEWAY_OPCODES.DISPATCH,
      t: "RESUMED",
      s: 2,
      d: {},
    });
    expect(resumedCount).toBe(1);
    client.destroy();
  });
});
