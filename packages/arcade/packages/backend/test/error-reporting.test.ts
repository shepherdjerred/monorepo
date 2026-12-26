import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { games, type GameId } from "@arcade/common/catalog.ts";
import { silentLogger } from "@shepherdjerred/discord-plays-core/logger.ts";
import {
  createSelfbotPooledUserbot,
  type SelfbotPooledUserbot,
} from "@shepherdjerred/discord-stream-lifecycle/pool/selfbot-client";
import { openTestDatabase } from "@discord-plays-mario-kart/backend/database/test-database.ts";

const reportMocks = vi.hoisted(() => ({
  reportGameError: vi.fn(),
  flushGameErrors: vi.fn<() => Promise<void>>().mockResolvedValue(),
}));

vi.mock("@shepherdjerred/discord-plays-core/entry.ts", () => reportMocks);

import { createApplication } from "#src/web/application.ts";
import { reportGameStartFailure } from "#src/web/error-reporting.ts";
import type { GameServerModule } from "#src/games/module.ts";
import { StatsStore } from "#src/stats/store.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  for (const close of cleanups.splice(0)) await close();
});

describe("Arcade Errors reporting", () => {
  it("reports failed game starts and unhandled Express 500s, while skipping UserError 4xx", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "arcade-err-test-"));
    const db = await openTestDatabase();
    const userbot = createSelfbotPooledUserbot("");
    const entry = {
      busy: false,
      userbot,
      guildIds: new Set(["444444444444444444"]),
    };

    const startError = new Error("emulator crashed during boot");
    const modules = new Map<GameId, GameServerModule<SelfbotPooledUserbot>>();
    modules.set("mk64", {
      definition: games.mk64,
      create: () => ({
        start: async () => {
          throw startError;
        },
        stop: vi.fn<() => Promise<void>>().mockResolvedValue(),
        input: vi.fn(),
        clearInput: vi.fn(),
        screenshot: async () => Buffer.alloc(0),
      }),
    });

    const statsFailure = new Error("sqlite read exploded");
    const stats = new StatsStore(db);
    vi.spyOn(stats, "read").mockRejectedValue(statsFailure);

    const app = createApplication({
      publicOrigin: "https://arcade.sjer.red",
      webAssets: stateRoot,
      stateRoot,
      maxSessions: 2,
      maxHeavySessions: 1,
      auth: {
        identify: async () => ({
          discordId: "111111111111111111",
          username: "player",
          name: "Player",
          avatarUrl: null,
        }),
      },
      access: {
        knownGuild: () => true,
        players: () => [],
        inVoice: () => true,
        moderator: async () => false,
        startTarget: async () => ({
          voiceChannelId: "222222222222222222",
          textChannelId: "333333333333333333",
        }),
        servers: async () => [],
      },
      pool: {
        canServe: () => true,
        acquire: () => {
          if (entry.busy) return null;
          entry.busy = true;
          return entry;
        },
        release: () => {
          entry.busy = false;
        },
      },
      stats,
      logger: silentLogger,
      enabled: async () => true,
      modules: () => modules,
    });
    app.mountPages();

    await new Promise<void>((resolve) => {
      app.server.listen(0, "127.0.0.1", resolve);
    });
    cleanups.push(async () => {
      await app.manager.shutdown();
      await app.channel.io.close();
      await userbot.destroy();
      await db.$disconnect();
      await rm(stateRoot, { recursive: true, force: true });
    });

    const address = app.server.address();
    if (address === null || typeof address === "string")
      throw new Error("HTTP server did not bind");
    const base = `http://127.0.0.1:${String(address.port)}`;

    // 1. Failed game start via HTTP POST /api/sessions -> reported with game.start tags
    const startRes = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://arcade.sjer.red",
      },
      body: JSON.stringify({
        guildId: "444444444444444444",
        gameId: "mk64",
      }),
    });
    expect(startRes.status).toBe(500);
    expect(reportMocks.reportGameError).toHaveBeenCalledWith(startError, {
      component: "arcade-session",
      operation: "game.start",
      gameId: "mk64",
      guildId: "444444444444444444",
      trigger: "http",
    });

    // 2. Unhandled Express 500 -> reported with http.request tags
    reportMocks.reportGameError.mockClear();
    const statsRes = await fetch(
      `${base}/api/stats?guildId=444444444444444444&gameId=mk64`,
    );
    expect(statsRes.status).toBe(500);
    expect(reportMocks.reportGameError).toHaveBeenCalledWith(statsFailure, {
      component: "arcade-http",
      operation: "http.request",
      method: "GET",
      route: "/api/stats",
    });

    // 3. Expected UserError (wrong origin -> 403) -> NOT reported
    reportMocks.reportGameError.mockClear();
    const forbiddenRes = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        guildId: "444444444444444444",
        gameId: "mk64",
      }),
    });
    expect(forbiddenRes.status).toBe(403);
    expect(reportMocks.reportGameError).not.toHaveBeenCalled();
  });

  it("tags Discord-triggered game start failures with trigger=discord", () => {
    const startError = new Error("dolphin failed to launch");
    reportGameStartFailure(silentLogger, {
      error: startError,
      gameId: "mk64",
      guildId: "444444444444444444",
      trigger: "discord",
    });

    expect(reportMocks.reportGameError).toHaveBeenCalledWith(startError, {
      component: "arcade-session",
      operation: "game.start",
      gameId: "mk64",
      guildId: "444444444444444444",
      trigger: "discord",
    });
  });
});
