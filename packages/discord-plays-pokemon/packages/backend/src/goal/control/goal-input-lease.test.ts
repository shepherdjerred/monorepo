import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GoalManager } from "#src/goal/goal-manager.ts";
import type { GoalProcess } from "#src/goal/goal-types.ts";
import {
  createGoalRuntimeDirectory,
  makeGoalTestConfig as makeGoalConfig,
} from "#src/goal/test-fixtures/goal-test-helpers.ts";

const createRuntimeDirectory = () =>
  createGoalRuntimeDirectory("pokemon-goal-lease");

function makeProcess(resolveOnKill = true): GoalProcess & {
  finish: (exitCode: number) => void;
  killRequested: Promise<undefined>;
  killed: () => boolean;
} {
  let killed = false;
  const { promise: exited, resolve } = Promise.withResolvers<number>();
  const { promise: killRequested, resolve: resolveKillRequested } =
    Promise.withResolvers<undefined>();
  return {
    stdout: null,
    stderr: null,
    exited,
    kill: () => {
      killed = true;
      resolveKillRequested(undefined);
      if (resolveOnKill) resolve(143);
    },
    finish: resolve,
    killRequested,
    killed: () => killed,
  };
}

class LeaseTracker {
  held = false;
  acquired = 0;
  released = 0;

  acquire = (): (() => void) => {
    if (this.held) throw new Error("lease already held");
    this.held = true;
    this.acquired += 1;
    return this.release;
  };

  private readonly release = (): void => {
    if (!this.held) throw new Error("lease released twice");
    this.held = false;
    this.released += 1;
  };
}

async function noopSendMessage(): Promise<void> {
  await Promise.resolve();
}

async function waitForRelease(tracker: LeaseTracker): Promise<void> {
  await vi.waitFor(() => {
    expect(tracker.held).toBe(false);
  });
}

const START_INPUT = {
  goal: "Walk to Route 101",
  requesterId: "user-a",
  channelId: "channel",
};

describe("GoalManager input lease", () => {
  const originalCodexAccessToken = Bun.env.CODEX_ACCESS_TOKEN;

  beforeEach(() => {
    Bun.env.CODEX_ACCESS_TOKEN = "test-key";
  });

  afterEach(() => {
    if (originalCodexAccessToken === undefined) {
      delete Bun.env.CODEX_ACCESS_TOKEN;
    } else {
      Bun.env.CODEX_ACCESS_TOKEN = originalCodexAccessToken;
    }
  });

  test("holds and releases input around normal completion", async () => {
    const tracker = new LeaseTracker();
    const process = makeProcess();
    const manager = new GoalManager({
      config: makeGoalConfig(await createRuntimeDirectory()),
      controlToken: "token",
      spawner: () => process,
      sendMessage: noopSendMessage,
      acquireInputLease: tracker.acquire,
    });

    const started = await manager.startGoal(START_INPUT);
    expect(started.kind).toBe("started");
    expect(tracker.held).toBe(true);
    process.finish(0);
    await waitForRelease(tracker);
    expect(tracker.released).toBe(1);
  });

  test("releases input on spawn and persistence failures", async () => {
    const spawnTracker = new LeaseTracker();
    const spawnManager = new GoalManager({
      config: makeGoalConfig(await createRuntimeDirectory()),
      controlToken: "token",
      spawner: () => {
        throw new Error("spawn failed");
      },
      sendMessage: noopSendMessage,
      acquireInputLease: spawnTracker.acquire,
    });
    await expect(spawnManager.startGoal(START_INPUT)).rejects.toThrow(
      "spawn failed",
    );
    expect(spawnTracker.released).toBe(1);

    const persistTracker = new LeaseTracker();
    const process = makeProcess(false);
    const runtimeDirectory = await createRuntimeDirectory();
    const persistManager = new GoalManager({
      config: { ...makeGoalConfig(runtimeDirectory), state_path: "." },
      controlToken: "token",
      spawner: () => process,
      sendMessage: noopSendMessage,
      acquireInputLease: persistTracker.acquire,
    });
    let rejected = false;
    const start = (async () => {
      try {
        return await persistManager.startGoal(START_INPUT);
      } catch (error) {
        rejected = true;
        throw error;
      }
    })();
    await process.killRequested;
    expect(process.killed()).toBe(true);
    expect(persistTracker.held).toBe(true);
    expect(rejected).toBe(false);
    process.finish(143);
    await expect(start).rejects.toThrow();
    expect(persistTracker.released).toBe(1);
  });

  test("holds the lease until a replaced process actually exits", async () => {
    const tracker = new LeaseTracker();
    const processes: ReturnType<typeof makeProcess>[] = [];
    const manager = new GoalManager({
      config: makeGoalConfig(await createRuntimeDirectory()),
      controlToken: "token",
      spawner: () => {
        const process = makeProcess(processes.length > 0);
        processes.push(process);
        return process;
      },
      sendMessage: noopSendMessage,
      acquireInputLease: tracker.acquire,
    });

    await manager.startGoal({ ...START_INPUT, goal: "First" });
    const replacement = manager.startGoal({ ...START_INPUT, goal: "Second" });
    const firstProcess = processes.at(0);
    if (firstProcess === undefined)
      throw new Error("first process not spawned");
    await firstProcess.killRequested;
    expect(firstProcess.killed()).toBe(true);
    expect(tracker.held).toBe(true);
    expect(tracker.acquired).toBe(1);
    firstProcess.finish(143);
    await replacement;
    expect(tracker.acquired).toBe(2);
    expect(tracker.released).toBe(1);
    await manager.shutdown();
    expect(processes[1]?.killed()).toBe(true);
    expect(tracker.released).toBe(2);
  });

  test("shutdown waits for an in-flight start and then stops it", async () => {
    const tracker = new LeaseTracker();
    const processes: ReturnType<typeof makeProcess>[] = [];
    const manager = new GoalManager({
      config: makeGoalConfig(await createRuntimeDirectory()),
      controlToken: "token",
      spawner: () => {
        const process = makeProcess();
        processes.push(process);
        return process;
      },
      sendMessage: noopSendMessage,
      acquireInputLease: tracker.acquire,
    });

    const starting = manager.startGoal(START_INPUT);
    const stopping = manager.shutdown();
    const startResult = await starting;
    expect(startResult.kind).toBe("started");
    await stopping;
    expect(processes).toHaveLength(1);
    expect(processes[0]?.killed()).toBe(true);
    expect(tracker.released).toBe(1);
    expect(manager.getStatus()).toBeUndefined();
    const afterShutdown = await manager.startGoal(START_INPUT);
    expect(afterShutdown.kind).toBe("disabled");
  });

  test("blocks new starts and holds the lease while old controls drain", async () => {
    const tracker = new LeaseTracker();
    const first = makeProcess(false);
    const second = makeProcess();
    const processes = [first, second];
    let controlToken: string | undefined;
    let goalId: string | undefined;
    const manager = new GoalManager({
      config: {
        ...makeGoalConfig(await createRuntimeDirectory()),
        max_runtime_minutes: 0,
      },
      controlToken: "token",
      spawner: (_args, options) => {
        controlToken = options.env.POKEMONCTL_TOKEN;
        goalId = options.env.POKEMONCTL_GOAL_ID;
        const process = processes.shift();
        if (process === undefined) throw new Error("missing process fixture");
        return process;
      },
      sendMessage: noopSendMessage,
      acquireInputLease: tracker.acquire,
    });

    await manager.startGoal(START_INPUT);
    if (controlToken === undefined || goalId === undefined) {
      throw new Error("goal control identity was not propagated");
    }
    const finishControl = manager.beginControlRequest(controlToken, goalId);
    if (finishControl === undefined) {
      throw new Error("active control request must be accepted");
    }
    expect(
      manager.beginControlRequest(controlToken, "stale-goal"),
    ).toBeUndefined();

    await first.killRequested;
    const busyBeforeExit = await manager.startGoal(START_INPUT);
    expect(busyBeforeExit.kind).toBe("busy");
    first.finish(143);
    await Promise.resolve();
    expect(tracker.held).toBe(true);
    const busyBeforeDrain = await manager.startGoal(START_INPUT);
    expect(busyBeforeDrain.kind).toBe("busy");

    finishControl();
    await waitForRelease(tracker);
    const restarted = await vi.waitFor(async () => {
      const result = await manager.startGoal(START_INPUT);
      expect(result.kind).toBe("started");
      return result;
    });
    expect(restarted.kind).toBe("started");
    await manager.shutdown();
  });

  test("releases a timed-out goal exactly once", async () => {
    const tracker = new LeaseTracker();
    const process = makeProcess();
    const runtimeDirectory = await createRuntimeDirectory();
    const manager = new GoalManager({
      config: {
        ...makeGoalConfig(runtimeDirectory),
        max_runtime_minutes: 0,
      },
      controlToken: "token",
      spawner: () => process,
      sendMessage: noopSendMessage,
      acquireInputLease: tracker.acquire,
    });

    await manager.startGoal(START_INPUT);
    await waitForRelease(tracker);
    expect(process.killed()).toBe(true);
    expect(tracker.released).toBe(1);
  });
});
