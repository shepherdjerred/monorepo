import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { isWithinHeartbeatHours } from "#src/brain/heartbeat-digest.ts";
import { readHeartbeatStatus, runHeartbeatTick } from "#src/brain/heartbeat.ts";
import type { ExecutionTarget } from "#src/node/seatbelt-target.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempHome = useTempDirFactory("iris-hb-test-");

async function createFixtureHarness() {
  const { config, store } = await createFixtureStore(await makeTempHome());
  const stubResult = {
    stdout: "",
    stderr: "",
    exitCode: 0,
    durationMs: 1,
    timedOut: false,
  };
  const stubTarget: ExecutionTarget = {
    id: "test-stub",
    exec: () => Promise.resolve(stubResult),
    execArgv: () => Promise.resolve(stubResult),
  };
  const runner = new FreeHandGatewayRunner({
    config,
    store,
    target: stubTarget,
  });
  return { config, store, runner };
}

describe("heartbeat quiet hours", () => {
  test("respects 08:30-22:00 America/Los_Angeles window", () => {
    // 2026-01-15 is PST (UTC-8)
    expect(isWithinHeartbeatHours(new Date("2026-01-15T16:29:00Z"))).toBe(
      false,
    );
    expect(isWithinHeartbeatHours(new Date("2026-01-15T16:30:00Z"))).toBe(true);
    expect(isWithinHeartbeatHours(new Date("2026-01-16T05:59:00Z"))).toBe(true);
    expect(isWithinHeartbeatHours(new Date("2026-01-16T06:00:00Z"))).toBe(
      false,
    );
  });
});

describe("runHeartbeatTick", () => {
  test("skips quietly outside active hours on scheduled ticks", async () => {
    const { config, store, runner } = await createFixtureHarness();
    const res = await runHeartbeatTick({
      config,
      store,
      runner,
      force: false,
      trigger: "scheduled",
      now: new Date("2026-01-15T15:00:00Z"), // 07:00 PST
    });
    expect(res.ran).toBe(false);
    expect(res.outcome).toBe("quiet_hours");
    const status = await readHeartbeatStatus(config);
    expect(status.lastOutcome).toBe("quiet_hours");
    store.close();
  });

  test("suppresses [SILENT] on scheduled ticks and skips unchanged snapshots", async () => {
    const { config, store, runner } = await createFixtureHarness();
    const midday = new Date("2026-01-15T20:00:00Z"); // 12:00 PST

    const first = await runHeartbeatTick({
      config,
      store,
      runner,
      force: false,
      trigger: "scheduled",
      now: midday,
    });
    expect(first.ran).toBe(true);
    expect(first.outcome).toBe("silent");
    const state = await store.loadSessionState("home");
    expect(state.messages).toHaveLength(0);

    const second = await runHeartbeatTick({
      config,
      store,
      runner,
      force: false,
      trigger: "scheduled",
      now: midday,
    });
    expect(second.ran).toBe(false);
    expect(second.outcome).toBe("unchanged");
    store.close();
  });

  test("posts alert and marks Home unread when heartbeat notifies", async () => {
    const { config, store, runner } = await createFixtureHarness();
    await writeFile(
      path.join(config.irisHome, "HEARTBEAT.md"),
      "FIXTURE_NOTIFY: surface alert\n",
      "utf8",
    );
    const res = await runHeartbeatTick({
      config,
      store,
      runner,
      force: true,
      trigger: "scheduled",
    });
    expect(res.ran).toBe(true);
    expect(res.outcome).toBe("notified");
    const home = store.getSession("home");
    expect(home?.unreadCount).toBe(1);
    const { messages } = await store.loadSessionState("home");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.source).toBe("heartbeat");
    store.close();
  });

  test("retries the same snapshot after a failed delegated heartbeat check", async () => {
    const { config, store, runner } = await createFixtureHarness();
    const midday = new Date("2026-01-15T20:00:00Z"); // 12:00 PST
    const delegateSpy = vi
      .spyOn(runner, "runDelegated")
      .mockResolvedValueOnce({
        ok: false,
        text: "",
        modelId: "fixture",
        steps: 0,
        inputTokens: 0,
        outputTokens: 0,
        error: "Temporary gateway 503",
      })
      .mockResolvedValueOnce({
        ok: true,
        text: "Follow up on Alice's email",
        modelId: "fixture",
        steps: 1,
        inputTokens: 12,
        outputTokens: 8,
      });

    const failed = await runHeartbeatTick({
      config,
      store,
      runner,
      force: false,
      trigger: "scheduled",
      now: midday,
    });
    expect(failed.ran).toBe(true);
    expect(failed.outcome).toBe("error");

    const retried = await runHeartbeatTick({
      config,
      store,
      runner,
      force: false,
      trigger: "scheduled",
      now: midday,
    });
    expect(retried.ran).toBe(true);
    expect(retried.outcome).toBe("notified");
    const { messages } = await store.loadSessionState("home");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.source).toBe("heartbeat");

    const unchanged = await runHeartbeatTick({
      config,
      store,
      runner,
      force: false,
      trigger: "scheduled",
      now: midday,
    });
    expect(unchanged.ran).toBe(false);
    expect(unchanged.outcome).toBe("unchanged");
    expect(delegateSpy).toHaveBeenCalledTimes(2);
    store.close();
  });

  test("reports running: true in readHeartbeatStatus while a tick is in flight", async () => {
    const { config, store, runner } = await createFixtureHarness();
    let sawRunningDuringTick = false;
    let sawTrigger: string | null = null;
    vi.spyOn(runner, "runDelegated").mockImplementation(async () => {
      const midStatus = await readHeartbeatStatus(config);
      sawRunningDuringTick = midStatus.running;
      sawTrigger = midStatus.runningTrigger;
      return {
        ok: true,
        text: "[SILENT]",
        modelId: config.defaultFastModel,
        steps: 1,
        inputTokens: 10,
        outputTokens: 2,
      };
    });

    await runHeartbeatTick({
      config,
      store,
      runner,
      force: true,
      trigger: "manual",
      now: new Date("2026-01-15T20:00:00Z"),
    });

    expect(sawRunningDuringTick).toBe(true);
    expect(sawTrigger).toBe("manual");
    const afterStatus = await readHeartbeatStatus(config);
    expect(afterStatus.running).toBe(false);
    expect(afterStatus.runningTrigger).toBeNull();
    store.close();
  });
});
