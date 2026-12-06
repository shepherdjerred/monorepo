import {
  DiscordGuildIdSchema,
  DiscordChannelIdSchema,
  type DiscordGuildId,
  type DiscordChannelId,
} from "@scout-for-lol/domain/identity/discord.ts";
import { describe, expect, test } from "vitest";
import { VoiceConnectionStatus } from "@discordjs/voice";
import { Client, GatewayIntentBits } from "discord.js";
import {
  VoiceManager,
  type EstablishVoiceConnection,
  type VoiceManagerConnection,
} from "#src/voice/voice-manager.ts";
import { enqueuePerKey } from "#src/utils/enqueue-per-key.ts";

const GUILD = "100000000000000001";
const OTHER_GUILD = "200000000000000002";

/**
 * Flush microtasks until `condition` holds. `enqueuePerKey`'s chaining is
 * plain promise composition with no fake timers to advance, and a queued
 * task's own async work can land an unpredictable number of microtask hops
 * after the promise that unblocked it — so tests wait for the actual effect
 * instead of asserting a specific tick count.
 */
async function waitUntil(
  condition: () => boolean,
  maxTicks = 50,
): Promise<void> {
  for (let tick = 0; tick < maxTicks && !condition(); tick++) {
    await Promise.resolve();
  }
  if (!condition()) {
    throw new Error("waitUntil: condition never became true");
  }
}

class FakeConnection implements VoiceManagerConnection {
  destroyed = false;
  status: VoiceConnectionStatus = VoiceConnectionStatus.Ready;
  constructor(readonly channelId: DiscordChannelId) {}

  get state(): { status: VoiceConnectionStatus } {
    return { status: this.status };
  }

  destroy(): void {
    this.destroyed = true;
    this.status = VoiceConnectionStatus.Destroyed;
  }
}

type Harness = {
  manager: VoiceManager<FakeConnection>;
  established: FakeConnection[];
  lost: DiscordGuildId[];
  loseConnection: (connection: FakeConnection) => void;
};

function managerHarness(): Harness {
  const established: FakeConnection[] = [];
  const lost: DiscordGuildId[] = [];
  const lostCallbacks = new Map<FakeConnection, () => void>();
  const establish: EstablishVoiceConnection<FakeConnection> = ({
    channelId,
    onConnectionLost,
  }) => {
    const connection = new FakeConnection(channelId);
    established.push(connection);
    lostCallbacks.set(connection, onConnectionLost);
    return Promise.resolve(connection);
  };
  const manager = new VoiceManager<FakeConnection>(establish);
  manager.onConnectionLost((guildId) => {
    lost.push(guildId);
  });
  // The client is only dereferenced for null checks in the tested paths.
  manager.setClient(new Client({ intents: [GatewayIntentBits.Guilds] }));
  return {
    manager,
    established,
    lost,
    loseConnection: (connection) => {
      lostCallbacks.get(connection)?.();
    },
  };
}

function deferredSignal() {
  const state: { resolve: () => void } = { resolve: doNothing };
  const promise = new Promise<void>((resolve) => {
    state.resolve = resolve;
  });
  return {
    promise,
    resolve: () => {
      state.resolve();
    },
  };
}

function deferredEstablish(): {
  readonly establish: EstablishVoiceConnection<FakeConnection>;
  readonly releases: (() => void)[];
  readonly calls: () => number;
} {
  const releases: (() => void)[] = [];
  let calls = 0;
  return {
    establish: ({ channelId }) =>
      new Promise((resolve) => {
        calls += 1;
        releases.push(() => {
          resolve(new FakeConnection(channelId));
        });
      }),
    releases,
    calls: () => calls,
  };
}

function doNothing(): void {
  /* replaced synchronously by the Promise constructor */
}

describe("VoiceManager", () => {
  test("joinChannel establishes a connection and replaces any existing one", async () => {
    const h = managerHarness();
    const guildId = DiscordGuildIdSchema.parse(GUILD);
    const first = await h.manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("821154293094080273"),
    );
    expect(h.manager.getConnection(guildId)).toBe(first);
    expect(h.manager.isConnected(guildId)).toBe(true);

    const second = await h.manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("825942084019419946"),
    );
    expect(first.destroyed).toBe(true);
    expect(h.manager.getConnection(guildId)).toBe(second);
    expect(h.manager.isConnected(guildId)).toBe(true);
  });

  test("concurrent joinChannel calls serialize establish() per guild without leaking", async () => {
    const deferred = deferredEstablish();
    const { releases } = deferred;
    const manager = new VoiceManager<FakeConnection>(deferred.establish);
    manager.setClient(new Client({ intents: [GatewayIntentBits.Guilds] }));
    const guildId = DiscordGuildIdSchema.parse(GUILD);

    const firstJoin = manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("826727563249461075"),
    );
    const secondJoin = manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("824438461415009706"),
    );

    expect(deferred.calls()).toBe(1);
    releases[0]?.();
    const firstConnection = await firstJoin;
    await waitUntil(() => deferred.calls() === 2);
    releases[1]?.();
    const secondConnection = await secondJoin;

    expect(deferred.calls()).toBe(2);
    expect(firstConnection.destroyed).toBe(true);
    expect(manager.getConnection(guildId)).toBe(secondConnection);
  });

  test("leaveChannel destroys and forgets the connection", async () => {
    const h = managerHarness();
    const guildId = DiscordGuildIdSchema.parse(GUILD);
    const connection = await h.manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("825942084019419946"),
    );
    h.manager.leaveChannel(guildId);
    expect(connection.destroyed).toBe(true);
    expect(h.manager.getConnection(guildId)).toBeUndefined();
    expect(h.manager.isConnected(guildId)).toBe(false);
  });

  test("leaveAll destroys every guild connection", async () => {
    const h = managerHarness();
    const firstGuild = DiscordGuildIdSchema.parse(GUILD);
    const secondGuild = DiscordGuildIdSchema.parse(OTHER_GUILD);
    const first = await h.manager.joinChannel(
      firstGuild,
      DiscordChannelIdSchema.parse("825942084019419946"),
    );
    const second = await h.manager.joinChannel(
      secondGuild,
      DiscordChannelIdSchema.parse("821154293094080273"),
    );
    h.manager.leaveAll();
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(true);
    expect(h.manager.getConnection(firstGuild)).toBeUndefined();
    expect(h.manager.getConnection(secondGuild)).toBeUndefined();
  });

  test("connection loss notifies listeners and forgets the guild", async () => {
    const h = managerHarness();
    const guildId = DiscordGuildIdSchema.parse(GUILD);
    const connection = await h.manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("825942084019419946"),
    );
    h.loseConnection(connection);
    expect(h.lost).toEqual([guildId]);
    expect(h.manager.getConnection(guildId)).toBeUndefined();
  });

  test("a stale connection's loss callback cannot forget its replacement", async () => {
    const h = managerHarness();
    const guildId = DiscordGuildIdSchema.parse(GUILD);
    const first = await h.manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("825942084019419946"),
    );
    const second = await h.manager.joinChannel(
      guildId,
      DiscordChannelIdSchema.parse("825942084019419946"),
    );
    h.loseConnection(first);
    expect(h.lost).toEqual([]);
    expect(h.manager.getConnection(guildId)).toBe(second);
  });
});

describe("enqueuePerKey", () => {
  test("runs tasks for one key strictly in order", async () => {
    const queues = new Map<string, Promise<unknown>>();
    const order: string[] = [];
    const gate = deferredSignal();
    const first = enqueuePerKey(queues, "g1", async () => {
      order.push("first-start");
      await gate.promise;
      order.push("first-end");
    });
    const second = enqueuePerKey(queues, "g1", () => {
      order.push("second-start");
      return Promise.resolve();
    });
    expect(order).toEqual(["first-start"]);
    gate.resolve();
    await first;
    await second;
    expect(order).toEqual(["first-start", "first-end", "second-start"]);
  });

  test("a failed task rejects its caller without poisoning the queue", async () => {
    const queues = new Map<string, Promise<unknown>>();
    const failing = enqueuePerKey(queues, "g1", () =>
      Promise.reject(new Error("task failed")),
    );
    await expect(failing).rejects.toThrow("task failed");
    await expect(
      enqueuePerKey(queues, "g1", () => Promise.resolve("ok")),
    ).resolves.toBe("ok");
    expect(queues.size).toBe(0);
  });

  test("keys queue independently", async () => {
    const queues = new Map<string, Promise<unknown>>();
    const gate = deferredSignal();
    const blocked = enqueuePerKey(queues, "g1", async () => {
      await gate.promise;
      return "g1";
    });
    await expect(
      enqueuePerKey(queues, "g2", () => Promise.resolve("g2")),
    ).resolves.toBe("g2");
    gate.resolve();
    await expect(blocked).resolves.toBe("g1");
  });
});
