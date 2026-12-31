import { describe, expect, it, vi } from "vitest";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import {
  GATEWAY_OPCODES,
  WS_READY_STATE_OPEN,
  type GatewaySocketLike,
} from "@shepherdjerred/discord-user-gateway/protocol";
import {
  assertProbeCleanupHealthy,
  validatePersistOptions,
} from "#commands/discord/mint-tokens.ts";
import {
  assertDisjointPools,
  formatArcadeStreamingTokens,
  formatStreambotUserTokens,
  mintAndVerifyFromSource,
  syncMintedTokensToOnePassword,
} from "#lib/discord/mint-tokens.ts";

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

describe("discord mint-tokens helpers", () => {
  it("formats streambot comma-separated tokens and arcade JSON array tokens", () => {
    expect(formatStreambotUserTokens(["a", "b"])).toBe("a,b");
    expect(formatArcadeStreamingTokens(["c"])).toBe('["c"]');
  });

  it("rejects non-chrome profile and partial-pool mutations when persisting", () => {
    expect(() => {
      validatePersistOptions({
        probeOnly: false,
        profile: "chrome",
        streambotCount: 2,
        arcadeCount: 1,
      });
    }).not.toThrow();

    expect(() => {
      validatePersistOptions({
        probeOnly: false,
        profile: "safari",
        streambotCount: 2,
        arcadeCount: 1,
      });
    }).toThrow(/requires --profile chrome/);

    expect(() => {
      validatePersistOptions({
        probeOnly: false,
        profile: "chrome",
        streambotCount: 2,
        arcadeCount: 0,
      });
    }).toThrow(/both --streambot >= 1 and --arcade >= 1/);

    expect(() => {
      validatePersistOptions({
        probeOnly: true,
        profile: "safari",
        streambotCount: 0,
        arcadeCount: 0,
      });
    }).not.toThrow();
  });

  it("fails probe cleanup assertions when sacrificial logout or source check fails", () => {
    expect(() => {
      assertProbeCleanupHealthy({
        sacrificialLogoutOk: true,
        sourceStillAliveOk: true,
        sourceStillAliveStatus: 200,
      });
    }).not.toThrow();

    expect(() => {
      assertProbeCleanupHealthy({
        sacrificialLogoutOk: false,
        sourceStillAliveOk: true,
        sourceStillAliveStatus: 200,
      });
    }).toThrow(/logout/);

    expect(() => {
      assertProbeCleanupHealthy({
        sacrificialLogoutOk: true,
        sourceStillAliveOk: false,
        sourceStillAliveStatus: 401,
      });
    }).toThrow(/HTTP 401/);
  });

  it("rejects duplicate accounts within or across streambot and arcade pools", () => {
    const u1 = {
      userId: "1",
      tag: "one",
      guildCount: 2,
      heartbeatAcked: true,
      restStatus: 200,
      sessionsStatus: 200,
      sourceSessions: [],
    };
    const u2 = {
      userId: "2",
      tag: "two",
      guildCount: 2,
      heartbeatAcked: true,
      restStatus: 200,
      sessionsStatus: 200,
      sourceSessions: [],
    };
    const u3 = {
      userId: "3",
      tag: "three",
      guildCount: 1,
      heartbeatAcked: true,
      restStatus: 200,
      sessionsStatus: 200,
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

  it("mints via handoff, verifies READY + HEARTBEAT_ACK + REST 200, and syncs to 1Password", async () => {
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

    const edits: {
      vaultId: string;
      itemId: string;
      fieldAssignment: string;
    }[] = [];
    await syncMintedTokensToOnePassword({
      streambotTokens: [minted.token, "tok-2"],
      arcadeTokens: ["tok-3"],
      editItem: (params) => {
        edits.push({
          vaultId: params.vaultId,
          itemId: params.itemId,
          fieldAssignment: params.fieldAssignment,
        });
        return Promise.resolve();
      },
    });

    expect(edits).toEqual([
      {
        vaultId: "Homelab (Kubernetes)",
        itemId: "streambot-config",
        fieldAssignment: "USER_TOKENS[concealed]=minted-chrome-token,tok-2",
      },
      {
        vaultId: "Homelab (Kubernetes)",
        itemId: "Arcade credentials",
        fieldAssignment: 'DISCORD_STREAMING_TOKENS[concealed]=["tok-3"]',
      },
    ]);
  });
});
