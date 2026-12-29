import type { MediaFeatureGate } from "@shepherdjerred/streambot/config/media-features.ts";
import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import { SessionManager } from "@shepherdjerred/streambot/session/session-manager.ts";
import { buildPlaybackActors } from "@shepherdjerred/streambot/session/playback-actors.ts";
import { TeardownHold } from "@shepherdjerred/streambot/session/teardown-hold.ts";
import type {
  UserbotEntry,
  UserbotProvider,
} from "@shepherdjerred/streambot/pool/userbot-pool.ts";
import type { StreamerLike } from "@shepherdjerred/streambot/streamer/streamer-types.ts";
import type {
  CardOwner,
  PlayerCardPort,
} from "@shepherdjerred/streambot/discord/player-card/player-card-manager.ts";
import type { VoiceCloseInfo } from "@shepherdjerred/streambot/streamer/voice-close-source.ts";
import type {
  StallDisposition,
  StallInfo,
  StallListener,
} from "@shepherdjerred/streambot/streamer/stream-errors.ts";
import type {
  ResolvedSource,
  RunStreamInput,
} from "@shepherdjerred/streambot/machine/types.ts";
import {
  loadState,
  saveState,
  stateFilePath,
  type PersistedState,
} from "@shepherdjerred/streambot/state/persistence.ts";
import { voiceDisabledStreamerParts } from "./fake-streamer-voice.ts";
import {
  ChannelIdSchema,
  GuildIdSchema,
  UserIdSchema,
  type ChannelId,
} from "@shepherdjerred/streambot/types/ids.ts";

const GUILD = GuildIdSchema.parse("100000000000000001");
const CHANNEL_A = ChannelIdSchema.parse("100000000000000010");
const CHANNEL_B = ChannelIdSchema.parse("100000000000000011");
const STATUS = ChannelIdSchema.parse("100000000000000020");
const USER = UserIdSchema.parse("100000000000000099");

const RESOLVED: ResolvedSource = {
  title: "Clip",
  ffmpegInput: "/clip.mkv",
  mediaKind: "video",
  chapters: [],
};

/**
 * Fake streamer: joins/leaves instantly; runStream parks until the machine aborts it (SKIP/STOP).
 * `triggerVoiceClose` simulates Discord killing the voice session (fires the registered listener,
 * like the real streamer does from the fork's `close` event).
 */
type FakeStreamer = StreamerLike & {
  triggerVoiceClose: (info: VoiceCloseInfo) => void;
  triggerVoiceCloseForConnection: (
    connectionIndex: number,
    info: VoiceCloseInfo,
  ) => void;
  positionSeconds: { value: number | null };
  lastRunStreamInput: { value: RunStreamInput | null };
  /** Fire the registered stall listener, as the streamer's watchdogs do. */
  triggerStall: (info: StallInfo) => StallDisposition | null;
  runStreamCalls: { value: number };
  /** End the running segment naturally, as a finished file does. */
  endCurrentStream: () => void;
  goLiveReleases: string[];
};

function fakeStreamer(): FakeStreamer {
  let listener: ((info: VoiceCloseInfo) => void) | null = null;
  const connections: {
    close: { value: VoiceCloseInfo | null };
    listener: ((info: VoiceCloseInfo) => void) | null;
  }[] = [];
  const positionSeconds = { value: 0 };
  const lastRunStreamInput: { value: RunStreamInput | null } = { value: null };
  const runStreamCalls = { value: 0 };
  let stallListener: StallListener | null = null;
  let endCurrent: (() => void) | null = null;
  const goLiveReleases: string[] = [];
  const triggerVoiceCloseForConnection = (
    connectionIndex: number,
    info: VoiceCloseInfo,
  ): void => {
    const connection = connections[connectionIndex];
    if (connection === undefined) {
      throw new Error(
        `missing fake voice connection ${String(connectionIndex)}`,
      );
    }
    connection.close.value = info;
    connection.listener?.(info);
  };
  return {
    login: () => Promise.resolve(),
    guildIds: () => [GUILD],
    joinVoice: (input) => {
      connections.push({ close: { value: null }, listener });
      return Promise.resolve({
        guildId: input.guildId,
        channelId: input.channelId,
      });
    },
    runStream: (input, signal) =>
      new Promise<void>((resolve) => {
        runStreamCalls.value += 1;
        lastRunStreamInput.value = input;
        endCurrent = resolve;
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => {
          resolve();
        });
      }),
    leaveVoice: () => Promise.resolve(),
    ...voiceDisabledStreamerParts(),
    getPosition: () => positionSeconds.value,
    destroy: () => Promise.resolve(),
    lastVoiceCloseInfo: () => connections.at(-1)?.close.value ?? null,
    captureVoiceCloseSource: () => {
      const close = connections.at(-1)?.close ?? { value: null };
      return {
        lastVoiceCloseInfo: () => close.value,
        release: () => null,
      };
    },
    setVoiceCloseListener: (next) => {
      listener = next;
    },
    setStallListener: (next) => {
      stallListener = next;
    },
    triggerStall: (info) => stallListener?.(info) ?? null,
    runStreamCalls,
    endCurrentStream: () => {
      endCurrent?.();
    },
    releaseGoLive: (reason) => {
      goLiveReleases.push(reason);
    },
    goLiveReleases,
    triggerVoiceClose: (info) => {
      triggerVoiceCloseForConnection(connections.length - 1, info);
    },
    triggerVoiceCloseForConnection,
    positionSeconds,
    lastRunStreamInput,
  };
}

/** A fake pool with a fixed number of interchangeable userbots, tracking acquire/release. */
function fakePool(size: number) {
  const streamers: FakeStreamer[] = Array.from({ length: size }, () =>
    fakeStreamer(),
  );
  const entries: UserbotEntry[] = streamers.map((userbot) => ({
    userbot,
    guildIds: new Set([GUILD]),
    busy: false,
  }));
  let acquireCount = 0;
  const released: UserbotEntry[] = [];
  const provider: UserbotProvider = {
    acquire: (guildId) => {
      const entry = entries.find((e) => !e.busy && e.guildIds.has(guildId));
      if (entry === undefined) {
        return null;
      }
      entry.busy = true;
      acquireCount += 1;
      return entry;
    },
    release: (entry) => {
      entry.busy = false;
      released.push(entry);
    },
    canServe: (guildId) => entries.some((e) => e.guildIds.has(guildId)),
  };
  return {
    provider,
    acquireCount: () => acquireCount,
    released,
    streamers,
    entries,
  };
}

const dirs: string[] = [];
async function makeConfig(): Promise<Config> {
  const dir = await mkdtemp(path.join(tmpdir(), "streambot-session-"));
  dirs.push(dir);
  const base = loadConfig({
    BOT_TOKEN: "bot",
    USER_TOKENS: "user",
    VIDEOS_DIR: "/videos",
  });
  return {
    ...base,
    state: { dir, resumeMaxAgeSeconds: 3600 },
    idleTimeoutSeconds: 1,
  };
}

afterEach(async () => {
  // Teardown deletes state in the background. Without `force`, `rm` fails with ENOENT when a
  // concurrent change makes it revisit a directory it has already removed.
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitUntil timed out");
    }
    await sleep(10);
  }
}

async function waitForAsync(
  predicate: () => Promise<boolean>,
  timeoutMs = 3000,
): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitForAsync timed out");
    }
    await sleep(10);
  }
}

/** Records player-card posts so tests can assert a card reached the right channel. */
function recordingCardPort(): {
  port: PlayerCardPort;
  posts: { channelId: string; owner: CardOwner | null }[];
} {
  const posts: { channelId: string; owner: CardOwner | null }[] = [];
  let nextId = 0;
  return {
    posts,
    port: {
      post: (channelId, _payload, owner) => {
        posts.push({ channelId, owner });
        nextId += 1;
        return Promise.resolve(`card-${String(nextId)}`);
      },
      edit: () => Promise.resolve("ok"),
      strip: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      register: () => {
        /* routing is not exercised here */
      },
      unregister: () => {
        /* see register */
      },
    },
  };
}

function makeManager(
  config: Config,
  pool: UserbotProvider,
  featureGate?: MediaFeatureGate,
) {
  const announced: { channelId: string | null; message: string }[] = [];
  const cards = recordingCardPort();
  const manager = new SessionManager({
    config,
    pool,
    cards: cards.port,
    ...(featureGate === undefined ? {} : { featureGate }),
    resolveSource: () => Promise.resolve(RESOLVED),
    announce: (channelId, message) => {
      announced.push({ channelId, message });
      return Promise.resolve();
    },
  });
  return { manager, announced, cards };
}

async function sessionHarness(poolSize: number, config?: Config) {
  const resolvedConfig = config ?? (await makeConfig());
  const pool = fakePool(poolSize);
  return {
    config: resolvedConfig,
    pool,
    ...makeManager(resolvedConfig, pool.provider),
  };
}

function addFile(
  manager: SessionManager,
  channelId: ChannelId = CHANNEL_A,
  file?: { path: string; title: string },
) {
  const source = file ?? { path: "/clip.mkv", title: "Clip" };
  const handle = manager.ensureForPlay({
    guildId: GUILD,
    voiceChannelId: channelId,
    statusChannelId: STATUS,
  });
  expect(handle).not.toBeNull();
  handle?.dispatch({
    type: "ADD",
    source: { kind: "file", ...source },
    requesterId: USER,
  });
  return handle;
}

describe("SessionManager", () => {
  test("persists a recoverable session before native playback starts", async () => {
    const { manager, pool, config } = await sessionHarness(1);
    const streamer = pool.streamers[0];
    if (!streamer) throw new Error("Missing fake streamer");
    streamer.positionSeconds.value = 999; // A clock left over from a previous item.
    const original = streamer.runStream;
    let saved: PersistedState | null = null;
    streamer.runStream = async (input, signal) => {
      saved = await loadState(
        stateFilePath(config.state.dir, GUILD, CHANNEL_A),
        config.state.resumeMaxAgeSeconds,
      );
      await original(input, signal);
    };
    try {
      addFile(manager);
      await waitUntil(() => streamer.lastRunStreamInput.value !== null);
      expect(saved).toMatchObject({
        current: {
          source: { kind: "file", path: "/clip.mkv" },
          positionSeconds: 0,
        },
      });
    } finally {
      await manager.destroyAll();
    }
  });

  test("ensureForPlay returns null when no userbot is available", async () => {
    const config = await makeConfig();
    const pool = fakePool(0);
    const { manager } = makeManager(config, pool.provider);
    const handle = manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_A,
      statusChannelId: STATUS,
    });
    expect(handle).toBeNull();
  });

  test("a play starts a session that posts a player card", async () => {
    const { manager, cards, pool } = await sessionHarness(1);
    addFile(manager);

    await waitUntil(() => cards.posts.length > 0);
    expect(cards.posts[0]?.channelId).toBe(STATUS);
    expect(cards.posts[0]?.owner).toEqual({
      guildId: GUILD,
      voiceChannelId: CHANNEL_A,
    });
    expect(pool.acquireCount()).toBe(1);

    await manager.destroyAll();
  });

  test("a second play in the same channel reuses the session (no new userbot)", async () => {
    const { manager, pool } = await sessionHarness(2);
    addFile(manager, CHANNEL_A, { path: "/a.mkv", title: "A" });
    const second = manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_A,
      statusChannelId: STATUS,
    });
    expect(second).not.toBeNull();
    expect(pool.acquireCount()).toBe(1);

    await manager.destroyAll();
  });

  test("two channels in one guild get independent sessions + userbots", async () => {
    const { manager, pool } = await sessionHarness(2);

    manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_A,
      statusChannelId: STATUS,
    });
    manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_B,
      statusChannelId: STATUS,
    });
    expect(pool.acquireCount()).toBe(2);
    expect(manager.getExisting(GUILD, CHANNEL_A)).not.toBeNull();
    expect(manager.getExisting(GUILD, CHANNEL_B)).not.toBeNull();

    await manager.destroyAll();
  });

  test("STOP tears the session down and releases the userbot", async () => {
    const { manager, pool } = await sessionHarness(1);
    const handle = addFile(manager);
    // Let it reach streaming, then stop.
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_A) !== null);
    handle?.dispatch({ type: "STOP" });

    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_A) === null);
    expect(pool.released.length).toBe(1);
    // The userbot is free again — a fresh play acquires it.
    const again = manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_A,
      statusChannelId: STATUS,
    });
    expect(again).not.toBeNull();

    await manager.destroyAll();
  });

  test("activeRoomCount counts rooms with playback under way, not idle or paused ones", async () => {
    const { manager } = await sessionHarness(2);
    // A session that has not been given anything to play holds no stream.
    manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_B,
      statusChannelId: STATUS,
    });
    expect(manager.activeRoomCount()).toBe(0);

    const handle = addFile(manager);
    await waitUntil(() => handle?.view().state === "streaming");
    expect(manager.activeRoomCount()).toBe(1);

    handle?.dispatch({ type: "PAUSE", positionSeconds: 5 });
    await waitUntil(() => handle?.view().state === "paused");
    expect(manager.activeRoomCount()).toBe(0);

    handle?.dispatch({ type: "RESUME" });
    await waitUntil(() => handle?.view().state === "streaming");
    expect(manager.activeRoomCount()).toBe(1);

    handle?.dispatch({ type: "STOP" });
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_A) === null);
    expect(manager.activeRoomCount()).toBe(0);

    await manager.destroyAll();
  });

  test("resumeAll drops a persisted session no userbot can serve", async () => {
    // no member userbot exists for this guild
    expect(await resumeWithUnavailablePool(false)).toBe(false);
  });

  test("resumeAll forces restored items to video while the rollout flag is off", async () => {
    const config = await makeConfig();
    const file = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
    await saveState(file, persistedWithQueue());
    const pool = fakePool(1);
    const { manager } = makeManager(config, pool.provider, {
      history: () => Promise.resolve(false),
      musicOverVoice: () => Promise.resolve(false),
    });

    await manager.resumeAll();
    // State written by the previous binary carries no `mode`, so without re-applying the gate here
    // a restored song would be classified fresh and could take the voice transport in a guild the
    // feature is switched off for — a rollback that does not roll back.
    const view = manager.getExisting(GUILD, CHANNEL_A)?.view();
    const restored = view?.queue[0] ?? view?.current ?? null;
    if (restored === null) throw new Error("nothing was restored to inspect");
    expect(restored.source?.mode).toBe("video");
    await manager.destroyAll();
  });

  test("resumeAll keeps a persisted session when a member userbot is merely busy", async () => {
    // all member userbots currently busy
    expect(await resumeWithUnavailablePool(true)).toBe(true);
  });
});

describe("SessionManager shutdown", () => {
  test("destroyAll waits for a stopped session's resume-state deletion", async () => {
    const { oldFile, manager, stopAndAwaitTeardown } = await stoppableSession();
    await stopAndAwaitTeardown(CHANNEL_A);

    // No polling: the process exits (and the tests remove the directory) right after this.
    await manager.destroyAll();
    expect(await Bun.file(oldFile).exists()).toBe(false);
  });

  test("destroyAll waits for a moved session's resume state to be moved and deleted", async () => {
    const { oldFile, newFile, manager, stopAndAwaitTeardown } =
      await stoppableSession();
    expect(
      manager.moveSession({
        guildId: GUILD,
        fromChannelId: CHANNEL_A,
        toChannelId: CHANNEL_B,
      }),
    ).toBe(true);
    await stopAndAwaitTeardown(CHANNEL_B);

    await manager.destroyAll();
    expect(await Bun.file(oldFile).exists()).toBe(false);
    expect(await Bun.file(newFile).exists()).toBe(false);
  });
});

/** A streaming session with resume state on disk, and a STOP that resolves inside its teardown. */
async function stoppableSession() {
  const { config, pool, manager } = await sessionHarness(1);
  const { promise: released, resolve } = Promise.withResolvers<null>();
  const { release } = pool.provider;
  // Teardown releases the userbot synchronously, just before it starts deleting the state file.
  pool.provider.release = (entry) => {
    release(entry);
    resolve(null);
  };
  const handle = addFile(manager);
  await waitUntil(() => handle?.view().state === "streaming");
  const oldFile = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
  await waitForAsync(() => Bun.file(oldFile).exists());
  return {
    manager,
    oldFile,
    newFile: stateFilePath(config.state.dir, GUILD, CHANNEL_B),
    stopAndAwaitTeardown: async (channelId: ChannelId): Promise<void> => {
      manager.getExisting(GUILD, channelId)?.dispatch({ type: "STOP" });
      await released;
    },
  };
}

async function resumeWithUnavailablePool(canServe: boolean): Promise<boolean> {
  const config = await makeConfig();
  const file = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
  await saveState(file, persistedWithQueue());
  const { manager } = makeManager(config, {
    acquire: () => null,
    release: () => {
      /* unused */
    },
    canServe: () => canServe,
  });
  await manager.resumeAll();
  return await Bun.file(file).exists();
}

/** A persisted state with one queued item (so resumeAll has something to resume). */
function persistedWithQueue(): PersistedState {
  return {
    version: 2,
    savedAt: Date.now(),
    guildId: GUILD,
    channelId: CHANNEL_A,
    statusChannelId: STATUS,
    loop: "off",
    volume: 100,
    current: null,
    queue: [
      {
        source: { kind: "file", path: "/clip.mkv", title: "Clip" },
        requesterId: USER,
      },
    ],
    resumeAttempts: 0,
    resumeKey: null,
  };
}

/** A persisted snapshot keyed to a specific channel (used to prove a move carries the file across). */
function persistedAt(channelId: ChannelId): PersistedState {
  return { ...persistedWithQueue(), channelId };
}

/** Config with fast reconnect knobs for the voice-loss recovery tests. */
async function makeReconnectConfig(
  overrides: Partial<Config["reconnect"]> = {},
): Promise<Config> {
  const base = await makeConfig();
  return {
    ...base,
    reconnect: {
      enabled: true,
      delaySeconds: 1,
      maxAttempts: 2,
      ...overrides,
    },
  };
}

/** Start a session in CHANNEL_A and wait until it is streaming (its player card is posted). */
async function startStreaming(
  harness: Awaited<ReturnType<typeof sessionHarness>>,
): Promise<void> {
  addFile(harness.manager);
  await waitUntil(() => harness.cards.posts.length > 0);
}

/** Start a streaming session with fast reconnect knobs and return the active fake streamer. */
async function startReconnectStream(
  overrides: Partial<Config["reconnect"]> = {},
) {
  const harness = await sessionHarness(1, await makeReconnectConfig(overrides));
  await startStreaming(harness);
  const streamer = harness.pool.streamers[0];
  if (streamer === undefined) throw new Error("missing fake streamer");
  return { ...harness, streamer };
}

/** Trigger a voice close on the active streamer and wait for CHANNEL_A teardown. */
async function triggerVoiceCloseAndAwaitTeardown(
  harness: Awaited<ReturnType<typeof startReconnectStream>>,
  close: { code: number; deliberate: boolean },
): Promise<void> {
  harness.streamer.triggerVoiceClose({ ...close, atMs: Date.now() });
  await waitUntil(() => harness.manager.getExisting(GUILD, CHANNEL_A) === null);
}

/** Assert persisted state is deleted and the session stays down without re-acquiring. */
async function expectStayedDownWithoutState(
  harness: Awaited<ReturnType<typeof startReconnectStream>>,
): Promise<void> {
  const file = stateFilePath(harness.config.state.dir, GUILD, CHANNEL_A);
  await waitForAsync(async () => !(await Bun.file(file).exists()));
  await sleep(1500);
  expect(harness.manager.getExisting(GUILD, CHANNEL_A)).toBeNull();
  expect(harness.pool.acquireCount()).toBe(1);
  await harness.manager.destroyAll();
}

/** A session playing "Clip" with "Next" queued behind it. */
async function playingSession() {
  const harnessed = await sessionHarness(1);
  const streamer = harnessed.pool.streamers[0];
  if (!streamer) throw new Error("Missing fake streamer");
  const handle = addFile(harnessed.manager);
  handle?.dispatch({
    type: "ADD",
    source: { kind: "file", path: "/next.mkv", title: "Next" },
    requesterId: USER,
  });
  await waitUntil(() => streamer.runStreamCalls.value === 1);
  if (handle === null || handle === undefined) throw new Error("no handle");
  return { ...harnessed, streamer, handle };
}

/**
 * The alone-skip regression: when the last listener left, Discord stopped carrying our audio, the
 * send-side watchdog fired every 5 s, and each stall consumed a crash retry until the item was
 * marked failed and the queue advanced — burning queued tracks until the alone timer ended the
 * room. Captured incidents: 2026-12-10 07:33Z, 19:14Z and 2026-12-12 08:41Z.
 */
describe("SessionManager channel moves", () => {
  test("moveSession rekeys a live session to the new voice channel", async () => {
    const { manager, pool } = await sessionHarness(1);
    const handle = addFile(manager);
    await waitUntil(() => handle?.view().state === "streaming");

    expect(
      manager.moveSession({
        guildId: GUILD,
        fromChannelId: CHANNEL_A,
        toChannelId: CHANNEL_B,
      }),
    ).toBe(true);

    expect(manager.getExisting(GUILD, CHANNEL_A)).toBeNull();
    expect(manager.getExisting(GUILD, CHANNEL_B)).not.toBeNull();

    manager.getExisting(GUILD, CHANNEL_B)?.dispatch({ type: "STOP" });
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_B) === null);
    expect(pool.released.length).toBe(1);

    await manager.destroyAll();
  });

  test("a session stopped right after a move leaves no resume state", async () => {
    const { config, manager } = await sessionHarness(1);
    const handle = addFile(manager);
    await waitUntil(() => handle?.view().state === "streaming");
    const oldFile = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
    const newFile = stateFilePath(config.state.dir, GUILD, CHANNEL_B);
    await saveState(oldFile, persistedAt(CHANNEL_A));

    manager.moveSession({
      guildId: GUILD,
      fromChannelId: CHANNEL_A,
      toChannelId: CHANNEL_B,
    });
    manager.getExisting(GUILD, CHANNEL_B)?.dispatch({ type: "STOP" });
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_B) === null);

    // The move removes the old file last, so once both are gone nothing can bring one back.
    await waitForAsync(
      async () =>
        !(await Bun.file(oldFile).exists()) &&
        !(await Bun.file(newFile).exists()),
    );
    expect(await Bun.file(oldFile).exists()).toBe(false);
    expect(await Bun.file(newFile).exists()).toBe(false);

    await manager.destroyAll();
  });

  test("moveSession carries the resume-state file to the new channel path", async () => {
    const { config, manager } = await sessionHarness(1);
    const handle = addFile(manager);
    await waitUntil(() => handle?.view().state === "streaming");

    // Seed a snapshot at the OLD channel path so we can prove it follows the move (VOICE_TARGET_MOVED
    // alone writes no snapshot, so without moveState the new path would be empty).
    const oldFile = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
    await saveState(oldFile, persistedAt(CHANNEL_A));

    expect(
      manager.moveSession({
        guildId: GUILD,
        fromChannelId: CHANNEL_A,
        toChannelId: CHANNEL_B,
      }),
    ).toBe(true);

    const newFile = stateFilePath(config.state.dir, GUILD, CHANNEL_B);
    // moveState is fire-and-forget; wait for the new path to appear and the old one to vanish.
    await waitForAsync(
      async () =>
        (await Bun.file(newFile).exists()) &&
        !(await Bun.file(oldFile).exists()),
    );
    const moved = await loadState(newFile, 3600);
    expect(moved).not.toBeNull();
    // The file's channelId was rewritten to the destination so resume's channel check passes.
    expect(moved?.channelId).toBe(CHANNEL_B);

    manager.getExisting(GUILD, CHANNEL_B)?.dispatch({ type: "STOP" });
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_B) === null);

    await manager.destroyAll();
  });
});

describe("SessionManager send stalls in an empty room", () => {
  const SEND_STALL: StallInfo = {
    positionSeconds: 42,
    reason: "no audio frame reached the voice connection",
    sendDropReason: "not_ready",
  };

  test.each([
    "not_ready",
    "no_packetizer",
    "dave_pending",
    "unreported",
  ] as const)(
    "holds a %s send stall with nobody listening: same item, queue intact, no retry",
    async (sendDropReason) => {
      const { manager, streamer, handle } = await playingSession();
      try {
        manager.occupancy.markAlone(GUILD, CHANNEL_A);
        for (let stall = 0; stall < 5; stall += 1) {
          expect(streamer.triggerStall({ ...SEND_STALL, sendDropReason })).toBe(
            "hold",
          );
        }
        await sleep(50);

        expect(streamer.runStreamCalls.value).toBe(1);
        expect(handle.view()).toMatchObject({
          state: "streaming",
          current: { title: "Clip" },
          queue: [{ title: "Next" }],
        });
      } finally {
        await manager.destroyAll();
      }
    },
  );

  test("recovers the same send stall through the bounded retry while someone is listening", async () => {
    const { manager, streamer, handle } = await playingSession();
    try {
      expect(streamer.triggerStall(SEND_STALL)).toBe("recover");
      // The crash-retry path re-runs the same item at the stalled position.
      await waitUntil(() => streamer.runStreamCalls.value === 2);
      expect(streamer.lastRunStreamInput.value?.seekSeconds).toBe(42);
      expect(handle.view()).toMatchObject({
        current: { title: "Clip" },
        queue: [{ title: "Next" }],
      });
    } finally {
      await manager.destroyAll();
    }
  });

  test("an ffmpeg stall still recovers in an empty room", async () => {
    const { manager, streamer } = await playingSession();
    try {
      manager.occupancy.markAlone(GUILD, CHANNEL_A);
      expect(
        streamer.triggerStall({
          positionSeconds: 42,
          reason: "ffmpeg produced no output for 30s",
        }),
      ).toBe("recover");
      await waitUntil(() => streamer.runStreamCalls.value === 2);
    } finally {
      await manager.destroyAll();
    }
  });

  test("a listener rejoining after a hold keeps the held item playing, and later stalls recover", async () => {
    const { manager, streamer, handle } = await playingSession();
    try {
      manager.occupancy.markAlone(GUILD, CHANNEL_A);
      expect(streamer.triggerStall(SEND_STALL)).toBe("hold");
      manager.occupancy.markOccupied(GUILD, CHANNEL_A);
      await sleep(50);

      // The held segment was never torn down: frames landing again is playback continuing.
      expect(streamer.runStreamCalls.value).toBe(1);
      expect(handle.view()).toMatchObject({
        state: "streaming",
        current: { title: "Clip" },
      });
      // With someone back, a stall that persists is a real failure again.
      expect(streamer.triggerStall(SEND_STALL)).toBe("recover");
      await waitUntil(() => streamer.runStreamCalls.value === 2);
    } finally {
      await manager.destroyAll();
    }
  });
});

describe("SessionManager Go Live continuity", () => {
  test("keeps the Go Live stream between queued items and releases it once the queue runs dry", async () => {
    const { manager, streamer, handle } = await playingSession();
    try {
      streamer.endCurrentStream();
      await waitUntil(() => streamer.runStreamCalls.value === 2);
      expect(handle.view()).toMatchObject({ state: "streaming", queue: [] });
      expect(streamer.goLiveReleases).not.toContain("idle");

      streamer.endCurrentStream();
      await waitUntil(() => handle.view().state === "waiting");
      expect(streamer.goLiveReleases).toContain("idle");
    } finally {
      await manager.destroyAll();
    }
  });
});

describe("SessionManager voice-loss recovery", () => {
  test("transient close: state survives teardown and the session auto-resumes at position", async () => {
    const harness = await startReconnectStream();
    const { config, pool, manager, announced, streamer } = harness;

    streamer.positionSeconds.value = 123;
    await triggerVoiceCloseAndAwaitTeardown(harness, {
      code: 4006,
      deliberate: false,
    });

    // The session tears down with a visible reason, keeping the state file.
    const file = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
    expect(await Bun.file(file).exists()).toBe(true);
    await waitUntil(() =>
      announced.some((a) =>
        a.message.includes(
          "voice connection dropped (close code 4006) — reconnecting shortly",
        ),
      ),
    );

    // A stale clock must not overwrite the requested resume position before playback starts.
    streamer.positionSeconds.value = 999;
    // After the delay, it re-acquires the userbot and resumes at the checkpointed position.
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_A) !== null, 5000);
    expect(pool.acquireCount()).toBe(2);
    await waitUntil(
      () => streamer.lastRunStreamInput.value?.seekSeconds === 123,
    );
    const checkpoint = await loadState(file, config.state.resumeMaxAgeSeconds);
    expect(checkpoint?.current?.positionSeconds).toBe(123);

    await manager.destroyAll();
  });

  test("deliberate close (fresh 4014): stays down, deletes state, announces the kick", async () => {
    const harness = await startReconnectStream();
    await triggerVoiceCloseAndAwaitTeardown(harness, {
      code: 4014,
      deliberate: true,
    });
    await waitUntil(() =>
      harness.announced.some((a) =>
        a.message.includes(
          "streamer was disconnected from voice (close code 4014)",
        ),
      ),
    );
    // Long enough for the (not-scheduled) reconnect delay to have elapsed.
    await expectStayedDownWithoutState(harness);
  });

  test("a late 4014 reclassifies a gateway-first detach before reconnect", async () => {
    const harness = await startReconnectStream();
    const { config, pool, manager, announced, streamer } = harness;
    streamer.positionSeconds.value = 123;

    // The command gateway wins the race and initially has no close code, so recovery preserves
    // state and arms a transient reconnect.
    manager.notifyStreamerDetached({
      guildId: GUILD,
      channelId: CHANNEL_A,
    });
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_A) === null);

    // The Go-Live transport's close arrives after session teardown. The real streamer keeps this
    // close observation alive even though the session-layer callback has been cleared.
    streamer.triggerVoiceClose({
      code: 4014,
      deliberate: true,
      atMs: Date.now(),
    });

    await waitUntil(
      () =>
        announced.some((a) =>
          a.message.includes(
            "streamer was disconnected from voice (close code 4014) — staying disconnected",
          ),
        ),
      5000,
    );
    expect(manager.getExisting(GUILD, CHANNEL_A)).toBeNull();
    expect(pool.acquireCount()).toBe(1);
    const file = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
    await waitForAsync(async () => !(await Bun.file(file).exists()));

    await manager.destroyAll();
  });
});

describe("SessionManager incident-scoped voice recovery", () => {
  test("a late 4014 stays bound to its incident after the userbot is reused", async () => {
    const harness = await startReconnectStream();
    const { config, pool, manager, announced, streamer } = harness;

    manager.notifyStreamerDetached({
      guildId: GUILD,
      channelId: CHANNEL_A,
    });
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_A) === null);

    const replacement = manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_B,
      statusChannelId: STATUS,
    });
    if (replacement === null) {
      throw new Error("expected the released userbot to serve a new session");
    }
    replacement.dispatch({
      type: "ADD",
      source: { kind: "file", path: "/other.mkv", title: "Other" },
      requesterId: USER,
    });
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_B) !== null);

    streamer.triggerVoiceCloseForConnection(0, {
      code: 4014,
      deliberate: true,
      atMs: Date.now(),
    });

    await waitUntil(
      () =>
        announced.some((announcement) =>
          announcement.message.includes(
            "streamer was disconnected from voice (close code 4014) — staying disconnected",
          ),
        ),
      5000,
    );
    expect(manager.getExisting(GUILD, CHANNEL_A)).toBeNull();
    expect(manager.getExisting(GUILD, CHANNEL_B)).not.toBeNull();
    expect(pool.acquireCount()).toBe(2);
    const file = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
    await waitForAsync(async () => !(await Bun.file(file).exists()));

    await manager.destroyAll();
  });
});

describe("SessionManager voice recovery policy", () => {
  test("reconnect disabled: transient close stays down like today, but announces the reason", async () => {
    const harness = await startReconnectStream({ enabled: false });
    await triggerVoiceCloseAndAwaitTeardown(harness, {
      code: 4006,
      deliberate: false,
    });
    const stopped = harness.announced.find((a) =>
      a.message.includes("voice connection dropped (close code 4006)"),
    );
    expect(stopped).toBeDefined();
    expect((stopped?.message ?? "").includes("reconnecting")).toBe(false);
    await expectStayedDownWithoutState(harness);
  });

  test("manual re-play during the reconnect window wins; the timer no-ops", async () => {
    const harness = await startReconnectStream();
    const { pool, manager } = harness;
    await triggerVoiceCloseAndAwaitTeardown(harness, {
      code: 4006,
      deliberate: false,
    });

    // User re-plays before the reconnect timer fires.
    const handle = manager.ensureForPlay({
      guildId: GUILD,
      voiceChannelId: CHANNEL_A,
      statusChannelId: STATUS,
    });
    expect(handle).not.toBeNull();
    handle?.dispatch({
      type: "ADD",
      source: { kind: "file", path: "/other.mkv", title: "Other" },
      requesterId: USER,
    });

    await sleep(1500);
    // Manual session (acquire #2) is intact; the recovery did not spawn a third acquire.
    expect(manager.getExisting(GUILD, CHANNEL_A)).not.toBeNull();
    expect(pool.acquireCount()).toBe(2);

    await manager.destroyAll();
  });

  test("saturated pool: waits (without burning the reconnect budget) then resumes when a userbot frees", async () => {
    const harness = await startReconnectStream({ maxAttempts: 2 });
    const { config, pool, manager, announced } = harness;
    await triggerVoiceCloseAndAwaitTeardown(harness, {
      code: 4006,
      deliberate: false,
    });
    // Steal the released userbot so every reconnect attempt finds the pool saturated (a member
    // userbot exists — canServe true — but it is busy serving another stream).
    const stolen = pool.provider.acquire(GUILD);
    if (stolen === null) throw new Error("expected to steal the freed userbot");

    // Several reconnect windows (delaySeconds: 1) elapse while the pool stays saturated. Because no
    // rejoin is ever attempted, the budget must NOT be consumed: no "Couldn't reconnect" exhaustion
    // announcement, and the state file is preserved so the movie isn't lost.
    await sleep(3500);
    expect(
      announced.some((a) => a.message.includes("Couldn't reconnect")),
    ).toBe(false);
    const file = stateFilePath(config.state.dir, GUILD, CHANNEL_A);
    expect(await Bun.file(file).exists()).toBe(true);
    expect(manager.getExisting(GUILD, CHANNEL_A)).toBeNull();

    // Free the userbot back into the pool — the next reconnect window acquires it and resumes.
    pool.provider.release(stolen);
    await waitUntil(() => manager.getExisting(GUILD, CHANNEL_A) !== null, 5000);
    // Original stream (#1), the steal (#2), and the successful resume (#3).
    expect(pool.acquireCount()).toBe(3);

    await manager.destroyAll();
  });
});

function leaveActorHarness() {
  const pool = fakePool(1);
  const streamer = pool.streamers[0];
  if (streamer === undefined) throw new Error("fake pool produced no bot");
  const left = { value: false };
  const entry: UserbotEntry = {
    userbot: {
      ...streamer,
      leaveVoice: () => {
        left.value = true;
        return Promise.resolve();
      },
    },
    guildIds: new Set([GUILD]),
    busy: false,
  };
  const hold = new TeardownHold(() => {
    throw new Error("teardown must not run under a hold");
  });
  const actors = buildPlaybackActors({
    entry,
    resolveSource: () => Promise.resolve(RESOLVED),
    teardownHold: () => hold,
  });
  return { actors, hold, left };
}

describe("playback actors", () => {
  test("the voice disconnect waits for a held assistant transaction", async () => {
    const { actors, hold, left } = leaveActorHarness();
    const release = hold.acquire();

    // A voice `stop` dispatches STOP from inside its own transaction: the machine reaches `leaving`
    // while the assistant is still speaking its confirmation over this very voice connection.
    const leaving = actors.leaveVoice(
      { voice: { guildId: GUILD, channelId: CHANNEL_A } },
      new AbortController().signal,
    );
    await Bun.sleep(0);
    expect(left.value).toBe(false);

    release();
    await leaving;
    expect(left.value).toBe(true);
  });

  test("an aborted leave stops waiting on the hold and never disconnects late", async () => {
    const { actors, hold, left } = leaveActorHarness();
    const release = hold.acquire();

    // The machine's leaving-state wedge guard aborts the invoke while the voice transaction
    // still holds the drain; the leave must reject promptly and never disconnect afterwards.
    const controller = new AbortController();
    const leaving = actors.leaveVoice(
      { voice: { guildId: GUILD, channelId: CHANNEL_A } },
      controller.signal,
    );
    controller.abort(new Error("leaving-state wedge guard"));
    await expect(leaving).rejects.toThrow("leaving-state wedge guard");
    expect(left.value).toBe(false);

    release();
    await Bun.sleep(0);
    expect(left.value).toBe(false);
  });
});
