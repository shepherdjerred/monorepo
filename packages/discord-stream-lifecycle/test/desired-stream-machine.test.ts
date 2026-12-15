import { describe, expect, test } from "vitest";
import { createActor, waitFor } from "xstate";
import { createDesiredStreamMachine } from "@shepherdjerred/discord-stream-lifecycle";
import {
  deferred,
  makeStreamMachineHarness,
  type StreamMachineHarness,
} from "./fixtures/machine-harness.ts";

function createHarnessActor(h: StreamMachineHarness) {
  return createActor(createDesiredStreamMachine(h.deps), {
    input: { voiceTarget: { guildId: "guild-1", channelId: "channel-1" } },
  });
}

async function startDesiredStream(options: { holdLeave?: boolean } = {}) {
  const h = makeStreamMachineHarness({ retryDelayMs: 10 });
  if (options.holdLeave) {
    h.gates.leave = deferred<true>();
  }
  const actor = createHarnessActor(h);
  actor.start();
  actor.send({ type: "SET_DESIRED", desired: true });
  await waitFor(actor, (s) => s.context.frameSink !== null);
  return { h, actor };
}

describe("desired stream machine", () => {
  test("desired=true brings stream up and desired=false takes it down", async () => {
    const { h, actor } = await startDesiredStream();
    expect(actor.getSnapshot().context.frameSink).toBe(h.encoder.sink);

    actor.send({ type: "SET_DESIRED", desired: false });
    await waitFor(actor, (s) => s.context.frameSink === null);
    expect(actor.getSnapshot().context.desired).toBe(false);
    actor.stop();
  });

  test("flapping while joining converges to final desired=true", async () => {
    const h = makeStreamMachineHarness({ retryDelayMs: 10 });
    h.gates.join = deferred<true>();
    const actor = createHarnessActor(h);
    actor.start();

    actor.send({ type: "SET_DESIRED", desired: true });
    actor.send({ type: "SET_DESIRED", desired: false });
    actor.send({ type: "SET_DESIRED", desired: true });
    h.gates.join.resolve(true);

    await waitFor(actor, (s) => s.context.frameSink !== null, {
      timeout: 2000,
    });
    expect(actor.getSnapshot().context.desired).toBe(true);
    actor.stop();
  });

  test("START during teardown converges back to streaming", async () => {
    const { h, actor } = await startDesiredStream({ holdLeave: true });

    actor.send({ type: "SET_DESIRED", desired: false });
    await waitFor(actor, (s) => s.context.frameSink === null);
    actor.send({ type: "SET_DESIRED", desired: true });

    h.gates.leave.resolve(true);
    await waitFor(actor, (s) => s.context.frameSink !== null, {
      timeout: 2000,
    });
    expect(actor.getSnapshot().context.desired).toBe(true);
    actor.stop();
  });

  test("a settle while undesired stays down (no spurious restart)", async () => {
    const { actor } = await startDesiredStream();

    actor.send({ type: "SET_DESIRED", desired: false });
    await waitFor(actor, (s) => s.context.frameSink === null);

    // Give the machine room to (incorrectly) restart, then assert it didn't.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(actor.getSnapshot().context.frameSink).toBeNull();
    expect(actor.getSnapshot().context.desired).toBe(false);
    actor.stop();
  });

  test("VOICE_TARGET_MOVED forwarded during teardown rejoins the new channel", async () => {
    const { h, actor } = await startDesiredStream({ holdLeave: true });
    expect(h.joinTargets).toEqual(["channel-1"]);

    // Begin teardown (leave gated open), then move the target while the child is stopping.
    actor.send({ type: "SET_DESIRED", desired: false });
    await waitFor(actor, (s) => s.context.frameSink === null);
    actor.send({
      type: "VOICE_TARGET_MOVED",
      target: { guildId: "guild-1", channelId: "channel-2" },
    });
    actor.send({ type: "SET_DESIRED", desired: true });

    // Finish teardown — the reconciler restarts and must join the NEW channel, not the stale one.
    h.gates.leave.resolve(true);
    await waitFor(actor, (s) => s.context.frameSink !== null, {
      timeout: 2000,
    });
    expect(actor.getSnapshot().context.voiceTarget.channelId).toBe("channel-2");
    expect(h.joinTargets.at(-1)).toBe("channel-2");
    actor.stop();
  });

  test("external detach terminates and clears desired state", async () => {
    const { actor } = await startDesiredStream();
    actor.send({ type: "STREAMER_VOICE_DETACHED", reason: "kicked" });

    await waitFor(actor, (s) => s.context.teardownReason === "voiceDetached");
    expect(actor.getSnapshot().context.desired).toBe(false);
    expect(actor.getSnapshot().context.frameSink).toBeNull();
    actor.stop();
  });
});
