import { describe, expect, it, vi } from "vitest";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import {
  GATEWAY_OPCODES,
  WS_READY_STATE_OPEN,
  type GatewaySocketLike,
} from "@shepherdjerred/discord-user-gateway/protocol";
import {
  assertDisjointPools,
  formatArcadeStreamingTokens,
  formatStreambotUserTokens,
  mintAndVerifyFromSource,
  syncMintedTokensToOnePassword,
} from "#lib/discord/mint-tokens.ts";

class FakeGatewaySocket extends EventTarget implements GatewaySocketLike {
  readyState = WS_READY_STATE_OPEN;
  send(_data: string): void {
    // No-op fake socket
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

describe("discord mint-tokens helpers", () => {
  it("formats streambot comma-separated tokens and arcade JSON array tokens", () => {
    expect(formatStreambotUserTokens(["a", "b"])).toBe("a,b");
    expect(formatArcadeStreamingTokens(["c"])).toBe('["c"]');
  });

  it("rejects duplicate accounts within or across streambot and arcade pools", () => {
    const u1 = {
      userId: "1",
      tag: "one",
      guildCount: 2,
      restStatus: 200,
      soakSeconds: 15,
      sourceSessions: [],
    };
    const u2 = {
      userId: "2",
      tag: "two",
      guildCount: 2,
      restStatus: 200,
      soakSeconds: 15,
      sourceSessions: [],
    };
    const u3 = {
      userId: "3",
      tag: "three",
      guildCount: 1,
      restStatus: 200,
      soakSeconds: 15,
      sourceSessions: [],
    };

    expect(() => {
      assertDisjointPools({ streambot: [u1, u2], arcade: [u3] });
    }).not.toThrow();

    expect(() => {
      assertDisjointPools({ streambot: [u1, u2], arcade: [u2] });
    }).toThrow(/cannot be shared/);

    expect(() => {
      assertDisjointPools({ streambot: [u1, u1], arcade: [u3] });
    }).toThrow(/Duplicate Discord account/);
  });

  it("mints via handoff, verifies READY + /users/@me 200 across soak, and syncs to 1Password", async () => {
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
      soakSeconds: 15,
      apiBaseUrl: "https://api.example.test/v9",
      fetchImpl: fetchMock,
      sleep: () => Promise.resolve(),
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
    expect(minted.restStatus).toBe(200);

    const edits: { itemId: string; fieldAssignment: string }[] = [];
    await syncMintedTokensToOnePassword({
      streambotTokens: [minted.token, "tok-2"],
      arcadeTokens: ["tok-3"],
      editItem: (params) => {
        edits.push({
          itemId: params.itemId,
          fieldAssignment: params.fieldAssignment,
        });
        return Promise.resolve();
      },
    });

    expect(edits).toEqual([
      {
        itemId: "streambot-config",
        fieldAssignment: "USER_TOKENS[concealed]=minted-chrome-token,tok-2",
      },
      {
        itemId: "Arcade credentials",
        fieldAssignment: 'DISCORD_STREAMING_TOKENS[concealed]=["tok-3"]',
      },
    ]);
  });
});
