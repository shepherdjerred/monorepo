import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createTRPCClient,
  httpLink,
  routerType,
  TRPCClientError,
} from "@trpc/client";
import type { Hono } from "hono";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { getZipCacheDir, resolveAssetFilePath } from "#server/assets.ts";
import {
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifySessionToken,
} from "#server/auth.ts";
import { createScytheApp } from "#server/app.ts";
import { createMemoryRepo } from "#server/memory-repo.ts";
import type { TurnNotificationPayload } from "#server/notifications.ts";
import type { AppRouter } from "#server/router.ts";

const TrpcErrorDataSchema = z.object({
  data: z.object({
    code: z.string(),
    httpStatus: z.number(),
  }),
});

function extractSetCookieValue(
  setCookieHeader: string | null,
  cookieName: string,
): string | null {
  if (setCookieHeader === null) return null;
  const firstPart = setCookieHeader.split(";")[0]?.trim();
  if (firstPart === undefined) return null;
  const eqIdx = firstPart.indexOf("=");
  if (eqIdx <= 0) return null;
  return firstPart.slice(0, eqIdx) === cookieName
    ? decodeURIComponent(firstPart.slice(eqIdx + 1))
    : null;
}

function createAppClient(
  app: Hono,
  options?: { readonly hotseatSeat?: number },
) {
  let cookieValue: string | null = null;
  const client = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpLink({
        url: "http://localhost/trpc",
        fetch: async (input, init) => {
          const headers = new Headers(init?.headers);
          if (cookieValue !== null) {
            headers.set(
              "cookie",
              `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookieValue)}`,
            );
          }
          if (options?.hotseatSeat !== undefined) {
            headers.set("x-scythe-seat", String(options.hotseatSeat));
          }
          const reqInit: RequestInit = {
            ...(init?.method === undefined ? {} : { method: init.method }),
            ...(init?.body === undefined ? {} : { body: init.body }),
            ...(init?.signal === undefined || init.signal === null
              ? {}
              : { signal: init.signal }),
            headers,
          };
          const res = await app.request(input, reqInit);
          const nextCookie = extractSetCookieValue(
            res.headers.get("set-cookie"),
            SESSION_COOKIE_NAME,
          );
          if (nextCookie !== null) {
            cookieValue = nextCookie;
          }
          return res;
        },
      }),
    ],
  });
  return {
    client,
    getCookieToken: () => cookieValue,
  };
}

async function expectTrpcError(
  promise: Promise<unknown>,
  expected: { readonly code: string; readonly httpStatus: number },
): Promise<void> {
  try {
    await promise;
    expect.unreachable(`Expected TRPCClientError ${expected.code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(TRPCClientError);
    const parsed = TrpcErrorDataSchema.parse(error);
    expect(parsed.data.code).toBe(expected.code);
    expect(parsed.data.httpStatus).toBe(expected.httpStatus);
  }
}

async function setupTwoPlayerLobbyGame(app: Hono, seed = 42) {
  const alice = createAppClient(app);
  const bob = createAppClient(app);
  const created = await alice.client.games.create.mutate({
    hostDisplayName: "Alice",
    seed,
    config: {
      playerCount: 2,
      banBrokenCombos: true,
      enableCoinAuction: false,
      allowSimultaneousOverlap: true,
      hotseatMode: false,
    },
    seats: [
      { displayName: "Alice", faction: "polania", playerMat: "industrial" },
      { displayName: "Player 2", faction: "nordic", playerMat: "agricultural" },
    ],
    startImmediately: false,
  });
  const joined = await bob.client.games.join.mutate({
    inviteCode: created.game.inviteCode,
    displayName: "Bob",
  });
  return { alice, bob, created, joined, gameId: created.gameId };
}

async function writeSteamFixture(dir: string) {
  await mkdir(path.join(dir, "board"), { recursive: true });
  await mkdir(path.join(dir, "models"), { recursive: true });
  await mkdir(path.join(dir, "audio/sfx"), { recursive: true });
  await writeFile(
    path.join(dir, "board/map_main.webp"),
    new Uint8Array([1, 2, 3, 4]),
  );
  await writeFile(
    path.join(dir, "models/mech_polania.glb"),
    new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00]),
  );
  await writeFile(
    path.join(dir, "audio/sfx/sfx_click_mech.mp3"),
    new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17]),
  );
  const cardText = {
    encounters: {
      "1": ["A", "B", "C"].map((flavor) => ({
        flavor,
        effect: "Gain one coin.",
      })),
    },
    objectives: {
      "1": { title: "Fixture objective", description: "Fixture condition" },
    },
  };
  await writeFile(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      version: 2,
      cardText,
      assets: {
        "board/map_main": {
          path: "board/map_main.webp",
          width: 2560,
          height: 1280,
          sha256: "fixture-digest",
        },
      },
      models: {
        mech_polania: {
          path: "models/mech_polania.glb",
          sizeBytes: 6,
        },
      },
      audio: {
        sfx_click_mech: {
          path: "audio/sfx/sfx_click_mech.mp3",
          kind: "sfx",
        },
      },
      boardMeta: {
        stitched: true,
        upscaled: true,
        width: 7168,
        height: 4096,
      },
    }),
  );
  return cardText;
}

describe("Scythe server health, assets, and auth", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("healthz and procedural asset fallback", async () => {
    const repo = createMemoryRepo();
    const app = createScytheApp({ repo, assetsDir: "" });
    const { client } = createAppClient(app);

    const health = await app.request("/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const manifestRes = await app.request("/api/assets/manifest");
    expect(manifestRes.status).toBe(200);
    expect(await manifestRes.json()).toEqual({
      mode: "procedural",
      assets: {},
    });

    const rpcManifest = await client.assets.manifest.query();
    expect(rpcManifest).toEqual({ mode: "procedural", assets: {} });
  });

  test("steam asset manifest serving, GLB/MP3 range support, and path traversal rejection", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "scythe-assets-"));
    tempDirs.push(dir);
    const cardText = await writeSteamFixture(dir);

    const repo = createMemoryRepo();
    const app = createScytheApp({ repo, assetsDir: dir });

    const manifestRes = await app.request("/api/assets/manifest");
    expect(manifestRes.status).toBe(200);
    expect(await manifestRes.json()).toEqual({
      mode: "steam",
      cardText,
      assets: {
        "board/map_main": {
          url: "/api/assets/board/map_main.webp?v=fixture-digest",
          width: 2560,
          height: 1280,
        },
      },
      models: {
        mech_polania: {
          url: "/api/assets/models/mech_polania.glb",
          sizeBytes: 6,
        },
      },
      audio: {
        sfx_click_mech: {
          url: "/api/assets/audio/sfx/sfx_click_mech.mp3",
          kind: "sfx",
        },
      },
      boardMeta: {
        stitched: true,
        upscaled: true,
        width: 7168,
        height: 4096,
      },
    });

    const imgRes = await app.request(
      "/api/assets/board/map_main.webp?v=fixture-digest",
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await imgRes.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );

    const glbRes = await app.request("/api/assets/models/mech_polania.glb");
    expect(glbRes.status).toBe(200);
    expect(glbRes.headers.get("content-type")).toBe("model/gltf-binary");

    const rangeRes = await app.request(
      "/api/assets/audio/sfx/sfx_click_mech.mp3",
      {
        headers: { Range: "bytes=2-5" },
      },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-type")).toBe("audio/mpeg");
    expect(rangeRes.headers.get("content-range")).toBe("bytes 2-5/8");
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(
      new Uint8Array([12, 13, 14, 15]),
    );

    const missingRes = await app.request("/api/assets/board/missing.webp");
    expect(missingRes.status).toBe(404);

    const traversalEncoded = await app.request("/api/assets/..%2fetc%2fpasswd");
    expect(traversalEncoded.status).toBe(403);

    const traversalHttp = await app.request("/api/assets/%2e%2e/etc/passwd");
    expect([403, 404]).toContain(traversalHttp.status);

    expect(await resolveAssetFilePath(dir, "../etc/passwd")).toEqual({
      ok: false,
      status: 403,
    });
  });

  test("zip asset bundles unpack transparently into cache and serve manifest/files", async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "scythe-zip-src-"));
    const srcDir = path.join(workDir, "src");
    const zipPath = path.join(workDir, "bundle.zip");
    tempDirs.push(workDir, getZipCacheDir(zipPath));

    await mkdir(path.join(srcDir, "icons"), { recursive: true });
    await writeFile(
      path.join(srcDir, "icons/encounter_token.webp"),
      new Uint8Array([5, 6, 7, 8]),
    );
    await writeFile(
      path.join(srcDir, "manifest.json"),
      JSON.stringify({
        version: 2,
        assets: {
          "icons/encounter_token": {
            path: "icons/encounter_token.webp",
            width: 512,
            height: 512,
          },
        },
      }),
    );

    const zipProc = Bun.spawn(["zip", "-rq", zipPath, "."], {
      cwd: srcDir,
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await zipProc.exited).toBe(0);

    const app = createScytheApp({
      repo: createMemoryRepo(),
      assetsDir: zipPath,
    });
    const manifestRes = await app.request("/api/assets/manifest");
    expect(manifestRes.status).toBe(200);
    expect(await manifestRes.json()).toEqual({
      mode: "steam",
      assets: {
        "icons/encounter_token": {
          url: "/api/assets/icons/encounter_token.webp",
          width: 512,
          height: 512,
        },
      },
    });

    const assetRes = await app.request(
      "/api/assets/icons/encounter_token.webp",
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await assetRes.arrayBuffer())).toEqual(
      new Uint8Array([5, 6, 7, 8]),
    );
  });

  test("signed session cookies verify cleanly and reject tampering", () => {
    const session = { playerId: crypto.randomUUID(), displayName: "Alice" };
    const token = signSessionToken(session, "test-secret");
    expect(verifySessionToken(token, "test-secret")).toEqual(session);
    expect(verifySessionToken(`${token}x`, "test-secret")).toBeNull();
    expect(verifySessionToken(token, "wrong-secret")).toBeNull();
  });
});

describe("Scythe server gameplay, SSE, undo, replay, and hotseat", () => {
  test("lobby lifecycle, cookie auth, redaction, and SSE stream", async () => {
    const notifications: TurnNotificationPayload[] = [];
    const repo = createMemoryRepo();
    const app = createScytheApp({
      repo,
      assetsDir: "",
      sessionSecret: "unit-secret",
      sseHeartbeatMs: 5000,
      notifier: {
        notify: (payload) => {
          notifications.push(payload);
        },
      },
    });

    const alice = createAppClient(app);
    const bob = createAppClient(app);
    const observer = createAppClient(app);

    const created = await alice.client.games.create.mutate({
      hostDisplayName: "Alice",
      seed: 42,
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: true,
        hotseatMode: false,
      },
      seats: [
        { displayName: "Alice", faction: "polania", playerMat: "industrial" },
        {
          displayName: "Player 2",
          faction: "nordic",
          playerMat: "agricultural",
        },
      ],
      startImmediately: false,
    });
    expect(created.game.status).toBe("LOBBY");
    expect(created.view).toBeNull();

    const aliceToken = alice.getCookieToken();
    expect(aliceToken).not.toBeNull();
    expect(verifySessionToken(aliceToken ?? "", "unit-secret")).toEqual({
      playerId: created.session.playerId,
      displayName: "Alice",
    });

    const gameId = created.gameId;
    const listed = await alice.client.games.list.query();
    expect(listed.games.map((g) => g.id)).toContain(gameId);

    const sseAbort = new AbortController();
    const sseRes = await app.request(`/api/games/${gameId}/events`, {
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    const sseReader = sseRes.body?.getReader();

    const joined = await bob.client.games.join.mutate({
      inviteCode: created.game.inviteCode,
      displayName: "Bob",
    });
    expect(joined.game.status).toBe("ACTIVE");
    expect(joined.seatIndex).toBe(1);
    expect(joined.view?.players[1]?.secretObjectiveIds).not.toBeNull();
    expect(joined.view?.players[0]?.secretObjectiveIds).toBeNull();
    expect(notifications.some((n) => n.event === "game_started")).toBe(true);

    const obsView = await observer.client.games.getView.query({ gameId });
    expect(obsView.mySeat).toBeNull();
    expect(obsView.view?.players[0]?.secretObjectiveIds).toBeNull();
    expect(obsView.view?.players[1]?.secretObjectiveIds).toBeNull();
    expect(obsView.view?.players[0]?.secretCombatCardIds).toBeNull();

    const decoder = new TextDecoder();
    let sseText = "";
    for (let i = 0; i < 4; i++) {
      const chunk = await sseReader?.read();
      if (chunk === undefined || chunk.done) break;
      sseText += decoder.decode(chunk.value);
      if (sseText.includes("state_updated")) break;
    }
    expect(sseText).toContain("event: state_updated");
    expect(sseText).toContain(`"gameId":"${gameId}"`);
    sseAbort.abort();

    await expectTrpcError(
      bob.client.games.submitCommand.mutate({
        gameId,
        expectedVersion: joined.game.version,
        command: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
      }),
      { code: "FORBIDDEN", httpStatus: 403 },
    );
  });
});

describe("Scythe server concurrency, undo, replay, and hotseat", () => {
  test("optimistic concurrency 409, undo, undo barrier 412, and deterministic replay", async () => {
    const repo = createMemoryRepo();
    const app = createScytheApp({ repo, assetsDir: "" });
    const { alice, joined, gameId } = await setupTwoPlayerLobbyGame(app, 42);

    const step1 = await alice.client.games.submitCommand.mutate({
      gameId,
      expectedVersion: joined.game.version,
      command: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
    });
    expect(step1.view.seq).toBe(1);
    expect(step1.view.turn.canUndo).toBe(true);

    await expectTrpcError(
      alice.client.games.submitCommand.mutate({
        gameId,
        expectedVersion: joined.game.version,
        command: { type: "TOP_BOLSTER", seatIndex: 0, choice: "power" },
      }),
      { code: "CONFLICT", httpStatus: 409 },
    );

    const step2 = await alice.client.games.submitCommand.mutate({
      gameId,
      expectedVersion: step1.summary.version,
      command: { type: "TOP_BOLSTER", seatIndex: 0, choice: "power" },
    });
    expect(step2.view.turn.canUndoStep).toBe(true);
    expect(step2.view.turn.lastUndoableActionLabel).toBe("Bolster Power");

    // Step undo rolls back 1 action (seq 2 -> seq 1, keeping section selected)
    const stepUndone = await alice.client.games.undo.mutate({
      gameId,
      expectedVersion: step2.summary.version,
      seatIndex: 0,
      mode: "step",
    });
    expect(stepUndone.view.seq).toBe(1);
    expect(stepUndone.view.turn.selectedSectionIndex).toBe(0);
    expect(stepUndone.view.turn.topRowCompleted).toBe(false);

    // Turn undo from seq 1 clears section choice back to seq 0
    const undone = await alice.client.games.undo.mutate({
      gameId,
      expectedVersion: stepUndone.summary.version,
      seatIndex: 0,
      mode: "turn",
    });
    expect(undone.view.seq).toBe(0);
    expect(undone.view.turn.selectedSectionIndex).toBeNull();

    const ledgerAfterUndo = await alice.client.games.getLedger.query({
      gameId,
    });
    expect(ledgerAfterUndo).toHaveLength(2);
    expect(ledgerAfterUndo.every((ev) => ev.rolledBack)).toBe(true);

    const step1b = await alice.client.games.submitCommand.mutate({
      gameId,
      expectedVersion: undone.summary.version,
      command: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
    });
    const step2b = await alice.client.games.submitCommand.mutate({
      gameId,
      expectedVersion: step1b.summary.version,
      command: { type: "TOP_BOLSTER", seatIndex: 0, choice: "combat_card" },
    });
    expect(step2b.undoBarrier).toBe("COMBAT_CARD_DRAWN");
    expect(step2b.view.turn.canUndo).toBe(false);

    await expectTrpcError(
      alice.client.games.undo.mutate({
        gameId,
        expectedVersion: step2b.summary.version,
        seatIndex: 0,
      }),
      { code: "PRECONDITION_FAILED", httpStatus: 412 },
    );

    const ended = await alice.client.games.submitCommand.mutate({
      gameId,
      expectedVersion: step2b.summary.version,
      command: { type: "END_TURN", seatIndex: 0 },
    });
    expect(ended.summary.activeSeats).toEqual([1]);

    const replayAt1 = await alice.client.games.getReplayState.query({
      gameId,
      targetSeq: 1,
    });
    expect(replayAt1.view.seq).toBe(1);
    expect(replayAt1.view.turn.selectedSectionIndex).toBe(0);
    expect(replayAt1.view.turn.activeSeat).toBe(0);

    const replayAt3 = await alice.client.games.getReplayState.query({
      gameId,
      targetSeq: 3,
    });
    expect(replayAt3.view.seq).toBe(3);
    expect(replayAt3.view.turn.activeSeat).toBe(1);
  });

  test("hotseat mode uses x-scythe-seat header for perspective and command auth", async () => {
    const repo = createMemoryRepo();
    const app = createScytheApp({ repo, assetsDir: "" });
    const host = createAppClient(app);

    const created = await host.client.games.create.mutate({
      hostDisplayName: "Host",
      seed: 99,
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: false,
        hotseatMode: true,
      },
      seats: [
        { displayName: "P1", faction: "polania", playerMat: "industrial" },
        { displayName: "P2", faction: "nordic", playerMat: "agricultural" },
      ],
      startImmediately: true,
    });

    expect(created.game.status).toBe("ACTIVE");
    const gameId = created.gameId;

    const seat1Client = createAppClient(app, { hotseatSeat: 1 });
    const view1 = await seat1Client.client.games.getView.query({ gameId });
    expect(view1.mySeat).toBe(1);
    expect(view1.view?.players[1]?.secretObjectiveIds).not.toBeNull();
    expect(view1.view?.players[0]?.secretObjectiveIds).toBeNull();

    await expectTrpcError(
      seat1Client.client.games.submitCommand.mutate({
        gameId,
        expectedVersion: created.game.version,
        command: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
      }),
      { code: "FORBIDDEN", httpStatus: 403 },
    );

    const seat0Client = createAppClient(app, { hotseatSeat: 0 });
    const res = await seat0Client.client.games.submitCommand.mutate({
      gameId,
      expectedVersion: created.game.version,
      command: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
    });
    expect(res.view.seq).toBe(1);
  });

  test("AI seats auto-claim, reject human commands, and stepAi advances turns", async () => {
    const repo = createMemoryRepo();
    const app = createScytheApp({ repo, assetsDir: "" });
    const host = createAppClient(app);

    const created = await host.client.games.create.mutate({
      hostDisplayName: "Alice",
      seed: 77,
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: false,
        hotseatMode: false,
      },
      seats: [
        { displayName: "Alice", faction: "polania", playerMat: "industrial" },
        {
          displayName: "Nordic Bot",
          aiDifficulty: "medium",
          faction: "nordic",
          playerMat: "agricultural",
        },
      ],
      startImmediately: false,
    });
    expect(created.game.status).toBe("ACTIVE");
    expect(created.game.seats[1]?.claimed).toBe(true);
    expect(created.game.seats[1]?.aiDifficulty).toBe("medium");

    const gameId = created.gameId;
    await expectTrpcError(
      host.client.games.submitCommand.mutate({
        gameId,
        expectedVersion: created.game.version,
        command: { type: "CHOOSE_SECTION", seatIndex: 1, sectionIndex: 0 },
      }),
      { code: "FORBIDDEN", httpStatus: 403 },
    );

    const noStep = await host.client.games.stepAi.mutate({
      gameId,
      expectedVersion: created.game.version,
    });
    expect(noStep.stepped).toBe(false);

    let ver = created.game.version;
    for (const cmd of [
      { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 } as const,
      { type: "SKIP_TOP_ROW", seatIndex: 0 } as const,
      { type: "END_TURN", seatIndex: 0 } as const,
    ]) {
      const res = await host.client.games.submitCommand.mutate({
        gameId,
        expectedVersion: ver,
        command: cmd,
      });
      ver = res.summary.version;
    }

    const aiStep = await host.client.games.stepAi.mutate({
      gameId,
      expectedVersion: ver,
    });
    expect(aiStep.stepped).toBe(true);
    expect(aiStep.summary.version).toBe(ver + 1);
    expect(aiStep.view.seq).toBe(4);
  });
});
