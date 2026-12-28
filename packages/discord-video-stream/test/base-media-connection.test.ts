import { generateKeyPairSync } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import {
  BaseMediaConnection,
  type MediaConnectionCloseInfo,
  type VoiceGatewaySocket,
} from "../src/client/voice/BaseMediaConnection.js";
import { Streamer } from "../src/client/Streamer.js";
import {
  VoiceOpCodes,
  VoiceOpCodesBinary,
} from "../src/client/voice/VoiceOpCodes.js";

type Listener = (event: unknown) => void;

/** Records sends/closes and lets tests fire gateway events by hand. */
class FakeVoiceSocket {
  binaryType: WebSocket["binaryType"] = "arraybuffer";
  readyState: WebSocket["readyState"] = 1;
  readonly url: string;
  readonly sent: unknown[] = [];
  readonly closeCalls: (number | undefined)[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: Listener): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  // Real sockets emit `close` asynchronously; tests fire it explicitly via fireClose.
  close(code?: number): void {
    this.closeCalls.push(code);
  }

  fireClose(code: number): void {
    for (const listener of this.listeners.get("close") ?? []) {
      listener({ code });
    }
  }

  async fireMessage(data: string): Promise<void> {
    await Promise.all(
      (this.listeners.get("message") ?? []).map((listener) => listener({ data })),
    );
  }
}

const botId = "100000000000000001";
const channelId = "200000000000000001";

class TestMediaConnection extends BaseMediaConnection {
  readonly sockets: FakeVoiceSocket[] = [];

  override get serverId(): string {
    return "guild-1";
  }

  override get daveChannelId(): string {
    return channelId;
  }

  protected override createWebSocket(url: string): VoiceGatewaySocket {
    const socket = new FakeVoiceSocket(url);
    this.sockets.push(socket);
    return socket;
  }
}

function connect(): TestMediaConnection {
  const streamer = new Streamer(new DiscordUserGatewayClient());
  const conn = new TestMediaConnection(
    streamer,
    "guild-1",
    botId,
    channelId,
    () => {},
  );
  // Session + tokens gathered → start() creates the first (fake) websocket.
  conn.setSession("session-1");
  conn.setTokens("voice.example.discord.media", "token-1");
  expect(conn.sockets).toHaveLength(1);
  return conn;
}

function collectCloses(conn: TestMediaConnection): MediaConnectionCloseInfo[] {
  const closes: MediaConnectionCloseInfo[] = [];
  conn.on("close", (info) => closes.push(info));
  return closes;
}

function gatewayMessage(op: VoiceOpCodes, d: Record<string, unknown>): string {
  return JSON.stringify({ op, d });
}

function binaryGateway(op: VoiceOpCodesBinary, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.of(0, 1, op), payload]);
}

function syntheticExternalSender(): Buffer {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = publicKey.export({ format: "jwk" });
  if (x === undefined || y === undefined) {
    throw new Error("Synthetic P-256 key is missing coordinates");
  }
  const identity = Buffer.from("synthetic-server");
  return Buffer.concat([
    Buffer.of(0x40, 0x41, 4),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
    Buffer.of(0, 1, identity.length),
    identity,
  ]);
}

async function acknowledgeProtocol(conn: TestMediaConnection, protocolVersion: number) {
  await conn.handleProtocolAck({
    audio_codec: "opus",
    video_codec: "H264",
    dave_protocol_version: protocolVersion,
    media_session_id: 1,
    sdp: "",
  });
  const [socket] = conn.sockets;
  if (socket === undefined) throw new Error("Test connection has no gateway socket");
  return socket;
}

async function acknowledgeDave(conn: TestMediaConnection) {
  const socket = await acknowledgeProtocol(conn, 1);
  const session = conn.daveSession;
  if (session === undefined) throw new Error("Test connection did not initialize Davey");
  return { socket, session };
}

describe("BaseMediaConnection DAVE handshake", () => {
  test("applies an early external sender and ignores proposals before a local group", async () => {
    const conn = connect();
    const proposals = binaryGateway(VoiceOpCodesBinary.MLS_PROPOSALS, Buffer.of(0, 0));
    conn.handleBinaryMessages(proposals);
    conn.handleBinaryMessages(
      binaryGateway(VoiceOpCodesBinary.MLS_EXTERNAL_SENDER, syntheticExternalSender()),
    );
    const { socket, session } = await acknowledgeDave(conn);

    expect(session.epoch).toBe(0n);
    expect(conn.daveReady).toBe(false);
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]).toHaveProperty("0", VoiceOpCodesBinary.MLS_KEY_PACKAGE);

    conn.handleBinaryMessages(binaryGateway(VoiceOpCodesBinary.MLS_EXTERNAL_SENDER, Buffer.of(1)));
    conn.handleBinaryMessages(binaryGateway(VoiceOpCodesBinary.MLS_PROPOSALS, Buffer.of(0, 1)));
    expect(conn.daveSession).toBe(session);
    expect(session.epoch).toBe(0n);
    expect(socket.sent).toHaveLength(1);

    const withoutGroup = connect();
    const pending = await acknowledgeDave(withoutGroup);
    expect(pending.session.epoch).toBeNull();
    withoutGroup.handleBinaryMessages(proposals);
    expect(pending.socket.sent).toHaveLength(1);
  });

  test("prepares accepted commits before acknowledging and skips ignored commits", async () => {
    const conn = connect();
    const { socket, session } = await acknowledgeDave(conn);
    const ready = gatewayMessage(VoiceOpCodes.DAVE_TRANSITION_READY, { transition_id: 37 });
    const commit = vi.spyOn(session, "processCommit")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const prepare = vi.spyOn(session, "prepareTransition").mockImplementation(() => {
      expect(socket.sent).not.toContain(ready);
    });
    const update = binaryGateway(VoiceOpCodesBinary.MLS_ANNOUNCE_COMMIT_TRANSITION, Buffer.of(0, 37, 1));

    conn.handleBinaryMessages(update);
    expect(prepare).not.toHaveBeenCalled();
    expect(socket.sent).not.toContain(ready);

    conn.handleBinaryMessages(update);
    expect(commit).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledWith(37, 1);
    expect(socket.sent).toContain(ready);
  });

  test("passes recognized members to welcome and completes transition zero without an ACK", async () => {
    const conn = connect();
    const { socket, session } = await acknowledgeDave(conn);
    const peerId = "300000000000000001";
    await socket.fireMessage(gatewayMessage(VoiceOpCodes.CLIENTS_CONNECT, { user_ids: [peerId] }));
    const welcome = vi.spyOn(session, "processWelcome").mockImplementation(() => {});
    const prepare = vi.spyOn(session, "prepareTransition").mockImplementation(() => {});
    const execute = vi.spyOn(session, "executeTransition");

    conn.handleBinaryMessages(binaryGateway(VoiceOpCodesBinary.MLS_WELCOME, Buffer.of(0, 0, 1)));
    expect(welcome).toHaveBeenCalledWith(Buffer.of(1), [botId, peerId]);
    expect(prepare).toHaveBeenCalledWith(0, 1);
    expect(execute).not.toHaveBeenCalled();
    expect(socket.sent).toHaveLength(1);
  });

  test("keeps the current protocol when native execution refuses a transition", async () => {
    const conn = connect();
    const { socket, session } = await acknowledgeDave(conn);
    const prepare = vi.spyOn(session, "prepareTransition").mockImplementationOnce(() => {
      throw new Error("synthetic preparation failure");
    }).mockImplementation(() => {});
    const execute = vi.spyOn(session, "executeTransition")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const preparation = gatewayMessage(VoiceOpCodes.DAVE_PREPARE_TRANSITION, { transition_id: 37, protocol_version: 0 });
    const execution = gatewayMessage(VoiceOpCodes.DAVE_EXECUTE_TRANSITION, { transition_id: 37 });
    const ready = gatewayMessage(VoiceOpCodes.DAVE_TRANSITION_READY, { transition_id: 37 });

    await socket.fireMessage(preparation);
    expect(socket.sent).not.toContain(ready);
    await socket.fireMessage(execution);
    expect(execute).not.toHaveBeenCalled();
    await socket.fireMessage(preparation);
    expect(prepare).toHaveBeenCalledWith(37, 0);
    expect(socket.sent).toContain(ready);
    await socket.fireMessage(execution);
    expect(execute).toHaveBeenCalledWith(37);
    expect(conn.daveRequired).toBe(true);
    await socket.fireMessage(execution);
    expect(conn.daveRequired).toBe(false);
  });

  test("keeps transport-only sends until upgrade execution and recovers a staged welcome", async () => {
    const conn = connect();
    const socket = await acknowledgeProtocol(conn, 0);
    expect(conn.daveRequired).toBe(false);
    expect(conn.daveSession).toBeUndefined();
    await socket.fireMessage(gatewayMessage(VoiceOpCodes.DAVE_PREPARE_EPOCH, { epoch: 1, protocol_version: 1 }));
    const session = conn.daveSession;
    if (session === undefined) throw new Error("Test upgrade did not initialize Davey");
    expect(session.protocolVersion).toBe(1);
    expect(conn.daveRequired).toBe(false);
    const ready = gatewayMessage(VoiceOpCodes.DAVE_TRANSITION_READY, { transition_id: 37 });
    const invalid = gatewayMessage(VoiceOpCodes.MLS_INVALID_COMMIT_WELCOME, { transition_id: 37 });
    const welcome = binaryGateway(VoiceOpCodesBinary.MLS_WELCOME, Buffer.of(0, 37, 1));

    conn.handleBinaryMessages(welcome);
    expect(socket.sent).toContain(invalid);
    expect(socket.sent).not.toContain(ready);
    expect(socket.sent.at(-1)).toHaveProperty("0", VoiceOpCodesBinary.MLS_KEY_PACKAGE);
    expect(conn.daveSession).toBe(session);
    expect(conn.daveRequired).toBe(false);

    vi.spyOn(session, "processWelcome").mockImplementation(() => {});
    vi.spyOn(session, "prepareTransition").mockImplementation(() => {});
    const execute = vi.spyOn(session, "executeTransition").mockReturnValue(true);
    const passthrough = vi.spyOn(session, "setPassthroughMode");
    conn.handleBinaryMessages(welcome);
    expect(socket.sent).toContain(ready);
    expect(conn.daveRequired).toBe(false);
    await socket.fireMessage(gatewayMessage(VoiceOpCodes.DAVE_EXECUTE_TRANSITION, { transition_id: 37 }));
    expect(execute).toHaveBeenCalledWith(37);
    expect(passthrough).toHaveBeenCalledWith(false, 10);
    expect(conn.daveRequired).toBe(true);
  });

  test.each(["transition zero", "protocol ACK"])(
    "bounds inherited passthrough on secure initialization through %s",
    async (initialization) => {
      const conn = connect();
      const socket = await acknowledgeProtocol(conn, 0);
      await socket.fireMessage(
        gatewayMessage(VoiceOpCodes.DAVE_PREPARE_EPOCH, {
          epoch: 1,
          protocol_version: 1,
        }),
      );
      const session = conn.daveSession;
      if (session === undefined) throw new Error("Test epoch did not initialize Davey");
      const passthrough = vi.spyOn(session, "setPassthroughMode");

      if (initialization === "transition zero") {
        await socket.fireMessage(
          gatewayMessage(VoiceOpCodes.DAVE_PREPARE_TRANSITION, {
            transition_id: 0,
            protocol_version: 1,
          }),
        );
      } else {
        await acknowledgeProtocol(conn, 1);
      }

      expect(conn.daveRequired).toBe(true);
      expect(passthrough).toHaveBeenCalledExactlyOnceWith(false, 10);
    },
  );
});

describe("BaseMediaConnection close handling", () => {
  test("late gateway events cannot restart a stopped connection", () => {
    const conn = connect();
    conn.stop();
    conn.sockets[0]?.fireClose(1000);
    conn.setSession("next-session");
    conn.setTokens("voice.example.discord.media", "next-token");
    expect(conn.sockets).toHaveLength(1);
    expect(conn.status.started).toBe(false);
  });
  test("resumable close (4015) resumes internally without emitting close", () => {
    const conn = connect();
    const closes = collectCloses(conn);

    conn.sockets[0]?.fireClose(4015);

    expect(conn.sockets).toHaveLength(2);
    expect(closes).toHaveLength(0);
    expect(conn.status.resuming).toBe(true);
  });

  test("non-resumable close (4006) emits close with deliberate=false", () => {
    const conn = connect();
    const closes = collectCloses(conn);

    conn.sockets[0]?.fireClose(4006);

    expect(conn.sockets).toHaveLength(1);
    expect(closes).toEqual([
      { code: 4006, canResume: false, deliberate: false },
    ]);
  });

  test("disconnected close (4014) emits close with deliberate=true", () => {
    const conn = connect();
    const closes = collectCloses(conn);

    conn.sockets[0]?.fireClose(4014);

    expect(conn.sockets).toHaveLength(1);
    expect(closes).toEqual([{ code: 4014, canResume: false, deliberate: true }]);
  });

  test("local stop() suppresses both the close event and the phantom resume", () => {
    const conn = connect();
    const closes = collectCloses(conn);

    conn.stop();
    // The ws close that stop() triggered lands afterwards with a resumable-looking code.
    conn.sockets[0]?.fireClose(1000);

    expect(closes).toHaveLength(0);
    // Regression: upstream treated its own code-1000 close as resumable and opened a new socket.
    expect(conn.sockets).toHaveLength(1);
  });

  test("local stop() still surfaces a racing moderator disconnect exactly once", () => {
    const conn = connect();
    const closes = collectCloses(conn);

    conn.stop();
    // The command gateway can trigger teardown before this transport receives Discord's 4014.
    conn.sockets[0]?.fireClose(4014);
    conn.sockets[0]?.fireClose(4014);

    expect(closes).toEqual([
      { code: 4014, canResume: false, deliberate: true },
    ]);
    expect(conn.sockets).toHaveLength(1);
  });
});
