import { describe, expect, it, vi } from "vitest";
import { DiscordUserGatewayClient } from "./index.ts";
import { mintAndVerifyFromSource } from "./mint.ts";
import {
  GATEWAY_OPCODES,
  WS_READY_STATE_OPEN,
  type GatewaySocketLike,
} from "./protocol.ts";

class FakeGatewaySocket extends EventTarget implements GatewaySocketLike {
  readyState = WS_READY_STATE_OPEN;
  send(data: string): void {
    const parsed: unknown = JSON.parse(data);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "op" in parsed &&
      parsed.op === GATEWAY_OPCODES.HEARTBEAT
    ) {
      queueMicrotask(() => {
        this.receiveJson({ op: GATEWAY_OPCODES.HEARTBEAT_ACK, d: null });
      });
    }
  }
  close(): void {
    this.readyState = 3;
  }
  receiveJson(payload: unknown): void {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(payload) }),
    );
  }
}

describe("mintAndVerifyFromSource", () => {
  it("mints via handoff, verifies READY + HEARTBEAT_ACK + REST 200", async () => {
    const fetchMock = vi.fn((url: string): Promise<Response> => {
      if (url.endsWith("/users/@me")) {
        return Promise.resolve(
          Response.json(
            { id: "42", username: "glidiot_", discriminator: "0" },
            { status: 200 },
          ),
        );
      }
      if (url.endsWith("/auth/sessions")) {
        return Promise.resolve(Response.json({ user_sessions: [] }));
      }
      if (url.endsWith("/auth/handoff")) {
        return Promise.resolve(Response.json({ handoff_token: "ho-1" }));
      }
      if (url.endsWith("/auth/handoff/exchange")) {
        return Promise.resolve(
          Response.json({
            token: "minted-chrome-token",
            user: { id: "42", username: "glidiot_", discriminator: "0" },
          }),
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    });

    const minted = await mintAndVerifyFromSource({
      sourceToken: "safari-source",
      targetProfile: "chrome",
      buildNumber: 700_817,
      apiBaseUrl: "https://api.example.test/v9",
      fetchImpl: fetchMock,
      createClient: (options) =>
        new DiscordUserGatewayClient({
          ...options,
          createWebSocket: () => {
            const socket = new FakeGatewaySocket();
            queueMicrotask(() => {
              socket.receiveJson({
                op: GATEWAY_OPCODES.HELLO,
                d: { heartbeat_interval: 60_000 },
              });
              socket.receiveJson({
                op: GATEWAY_OPCODES.DISPATCH,
                s: 1,
                t: "READY",
                d: {
                  user: { id: "42", username: "glidiot_", discriminator: "0" },
                  session_id: "sess-1",
                  guilds: [{ id: "g1" }, { id: "g2" }],
                },
              });
            });
            return socket;
          },
        }),
    });

    expect(minted.token).toBe("minted-chrome-token");
    expect(minted.userId).toBe("42");
    expect(minted.tag).toBe("glidiot_");
    expect(minted.guildCount).toBe(2);
    expect(minted.heartbeatAcked).toBe(true);
    expect(minted.restStatus).toBe(200);
    expect(minted.sessionsStatus).toBe(200);
  });
});
