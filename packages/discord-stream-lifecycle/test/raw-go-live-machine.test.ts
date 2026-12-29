import { describe, expect, test } from "vitest";
import { createActor, waitFor } from "xstate";
import { createRawGoLiveMachine } from "@shepherdjerred/discord-stream-lifecycle";
import type {
  EncoderHandles,
  RawGoLiveDeps,
  RawGoLiveEvent,
} from "@shepherdjerred/discord-stream-lifecycle/types";
import {
  deferred,
  makeStreamMachineHarness,
  type StreamMachineHarness,
} from "./fixtures/machine-harness.ts";

function createHarnessActor(h: StreamMachineHarness, maxRetries = 3) {
  return createActor(createRawGoLiveMachine(h.deps), {
    input: {
      voiceTarget: { guildId: "guild-1", channelId: "channel-1" },
      maxRetries,
    },
  });
}

async function startStreamingActor(
  options: {
    holdLeave?: boolean;
    retryDelayMs?: number;
    maxRetries?: number;
  } = {},
) {
  const h = makeStreamMachineHarness({
    ...(options.retryDelayMs !== undefined && {
      retryDelayMs: options.retryDelayMs,
    }),
  });
  if (options.holdLeave) {
    h.gates.leave = deferred<true>();
  }
  const actor = createHarnessActor(h, options.maxRetries);
  actor.start();
  actor.send({ type: "START" });
  await waitFor(actor, (s) => s.matches("streaming"));
  return { h, actor };
}

async function startAfterFirstJoinFailure(retryDelayMs: number) {
  const h = makeStreamMachineHarness({ retryDelayMs });
  let attempts = 0;
  h.deps = {
    ...h.deps,
    joinVoice: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("voice join failed");
      }
    },
  };
  const actor = createHarnessActor(h, 2);
  actor.start();
  actor.send({ type: "START" });
  await waitFor(actor, (s) => s.matches("failed"));
  return { h, actor, getAttempts: () => attempts };
}

describe("raw Go-Live machine", () => {
  test("shutdown during an existing stop still reaches its terminal state", async () => {
    const { h, actor } = await startStreamingActor({ holdLeave: true });
    try {
      actor.send({ type: "STOP" });
      await waitFor(actor, (s) => s.matches("stopping"));
      actor.send({ type: "SHUTDOWN" });
      h.gates.leave.resolve(true);
      await waitFor(actor, (s) => s.status === "done", { timeout: 1000 });
      expect(actor.getSnapshot().context.teardownReason).toBe("shutdown");
    } finally {
      actor.stop();
    }
  });

  test("shutdown stops a blocked encoder before awaiting its exit", async () => {
    const h = makeStreamMachineHarness();
    const exited = deferred<true>();
    const encoder: EncoderHandles = {
      ...h.encoder,
      playing: (async () => {
        await exited.promise;
      })(),
      stop: () => {
        h.calls.push("stopEncoder");
        exited.resolve(true);
      },
    };
    const deps: RawGoLiveDeps = {
      ...h.deps,
      prepareEncoder: () => Promise.resolve(encoder),
      leaveVoice: async (playing) => {
        await playing;
        h.calls.push("encoderExited");
      },
    };
    const actor = createActor(createRawGoLiveMachine(deps), {
      input: { voiceTarget: { guildId: "guild-1", channelId: "channel-1" } },
    }).start();
    try {
      actor.send({ type: "START" });
      await waitFor(actor, (s) => s.matches("streaming"));
      actor.send({ type: "SHUTDOWN" });
      await waitFor(actor, (s) => s.status === "done", { timeout: 1000 });
      expect(h.calls).toEqual([
        "joinVoice",
        "runStream",
        "stopEncoder",
        "encoderExited",
      ]);
    } finally {
      actor.stop();
    }
  });
});

describe("raw Go-Live transitions", () => {
  test("happy path reaches streaming and stops back to idle", async () => {
    const { h, actor } = await startStreamingActor();

    expect(actor.getSnapshot().context.frameSink).toBe(h.encoder.sink);
    expect(h.calls).toEqual(["joinVoice", "prepareEncoder", "runStream"]);

    actor.send({ type: "STOP" });
    await waitFor(actor, (s) => s.matches("idle"));

    expect(actor.getSnapshot().context.frameSink).toBeNull();
    expect(h.calls).toContain("leaveVoice");
    actor.stop();
  });

  test("frame sink is non-null ONLY in the streaming state", async () => {
    const h = makeStreamMachineHarness();
    // Keep join pending so we can observe `joining` with no sink.
    h.gates.join = deferred<true>();
    const actor = createHarnessActor(h);

    const sinkByState = new Map<string, boolean>();
    actor.subscribe((s) => {
      const value =
        typeof s.value === "string" ? s.value : JSON.stringify(s.value);
      sinkByState.set(value, s.context.frameSink !== null);
    });
    actor.start();

    actor.send({ type: "START" });
    await waitFor(actor, (s) => s.matches("joining"));
    expect(actor.getSnapshot().context.frameSink).toBeNull();

    h.gates.join.resolve(true);
    await waitFor(actor, (s) => s.matches("streaming"));
    actor.send({ type: "STOP" });
    await waitFor(actor, (s) => s.matches("idle"));

    for (const [state, hadSink] of sinkByState) {
      expect(hadSink).toBe(state === "streaming");
    }
    actor.stop();
  });

  test("STOP during voice join aborts and never reaches streaming", async () => {
    const h = makeStreamMachineHarness();
    h.gates.join = deferred<true>();
    const actor = createHarnessActor(h);
    actor.start();

    actor.send({ type: "START" });
    await waitFor(actor, (s) => s.matches("joining"));
    actor.send({ type: "STOP" });

    expect(h.signals.join?.aborted).toBe(true);
    await waitFor(actor, (s) => s.matches("idle"));
    expect(h.calls).not.toContain("prepareEncoder");
    expect(h.calls).not.toContain("runStream");
    expect(h.calls).toContain("leaveVoice");
    expect(actor.getSnapshot().context.frameSink).toBeNull();
    actor.stop();
  });

  test("STOP during encoder preparation aborts before streaming", async () => {
    const h = makeStreamMachineHarness();
    h.gates.prepare = deferred<EncoderHandles>();
    const actor = createHarnessActor(h);
    actor.start();

    actor.send({ type: "START" });
    await waitFor(actor, (s) => s.matches("preparing"));
    const prepareSignal = await h.gates.prepareStarted.promise;
    actor.send({ type: "STOP" });

    expect(prepareSignal.aborted).toBe(true);
    await waitFor(actor, (s) => s.matches("idle"));
    expect(h.calls).not.toContain("runStream");
    actor.stop();
  });
});

describe("raw Go-Live retries and teardown", () => {
  test("join failure retries within the configured budget", async () => {
    const { actor, getAttempts } = await startAfterFirstJoinFailure(5);
    expect(actor.getSnapshot().context.lastError).toBe("voice join failed");

    await waitFor(actor, (s) => s.matches("streaming"), { timeout: 2000 });
    expect(getAttempts()).toBe(2);
    expect(actor.getSnapshot().context.retries).toBe(0);
    actor.stop();
  });

  test("retries are bounded then fall back to idle", async () => {
    const h = makeStreamMachineHarness({ retryDelayMs: 5 });
    h.deps = {
      ...h.deps,
      joinVoice: () => Promise.reject(new Error("always fails")),
    };
    const actor = createHarnessActor(h, 2);
    actor.start();

    actor.send({ type: "START" });
    await waitFor(
      actor,
      (s) => s.matches("idle") && s.context.lastError === null,
      { timeout: 2000 },
    );
    expect(actor.getSnapshot().value).toBe("idle");
    expect(actor.getSnapshot().context.lastError).toBeNull();
    actor.stop();
  });

  test("STOP cancels a pending reconnect", async () => {
    const h = makeStreamMachineHarness({ retryDelayMs: 10_000 });
    h.deps = {
      ...h.deps,
      joinVoice: () => Promise.reject(new Error("boom")),
    };
    const actor = createHarnessActor(h, 5);
    actor.start();

    actor.send({ type: "START" });
    await waitFor(actor, (s) => s.matches("failed"));

    actor.send({ type: "STOP" });
    await waitFor(actor, (s) => s.matches("idle"));
    expect(actor.getSnapshot().value).toBe("idle");
    actor.stop();
  });

  test("unexpected stream end enters reconnect path", async () => {
    const { h, actor } = await startStreamingActor({
      retryDelayMs: 1000,
      maxRetries: 1,
    });
    h.gates.run.resolve(true);

    await waitFor(actor, (s) => s.matches("failed"));
    expect(actor.getSnapshot().context.lastError).toBe(
      "stream ended unexpectedly",
    );
    actor.stop();
  });

  test("external voice detach terminates instead of retrying", async () => {
    const { actor } = await startStreamingActor();
    actor.send({ type: "STREAMER_VOICE_DETACHED", reason: "kicked" });

    await waitFor(actor, (s) => s.matches("terminated"));
    expect(actor.getSnapshot().context.teardownReason).toBe("voiceDetached");
    expect(actor.getSnapshot().context.frameSink).toBeNull();
    actor.stop();
  });

  test("admin move updates voice target and restarts from idle when desired externally", () => {
    const h = makeStreamMachineHarness();
    const actor = createHarnessActor(h);
    actor.start();

    actor.send({
      type: "VOICE_TARGET_MOVED",
      target: { guildId: "guild-1", channelId: "channel-2" },
    });

    expect(actor.getSnapshot().context.voiceTarget.channelId).toBe("channel-2");
    actor.stop();
  });

  test("START while failed respects the retry budget instead of bypassing it", async () => {
    // maxRetries=1: one auto-retry allowed. After it fails, retries reaches the cap, so a manual START
    // (e.g. a forwarded SET_DESIRED:true) must give up to idle rather than jumping back to joining and
    // bypassing canRetry.
    const h = makeStreamMachineHarness({ retryDelayMs: 1000 });
    h.deps = {
      ...h.deps,
      joinVoice: () => Promise.reject(new Error("voice join failed")),
    };
    const actor = createHarnessActor(h, 1);
    actor.start();

    actor.send({ type: "START" });
    await waitFor(actor, (s) => s.matches("failed"));
    expect(actor.getSnapshot().context.retries).toBe(1);
    expect(actor.getSnapshot().context.retries).toBe(
      actor.getSnapshot().context.maxRetries,
    );

    // Budget is exhausted — a manual START must not re-enter joining.
    actor.send({ type: "START" });
    await waitFor(actor, (s) => s.matches("idle"));
    expect(actor.getSnapshot().value).toBe("idle");
    actor.stop();
  });

  test("START while failed retries when budget remains", async () => {
    const { actor, getAttempts } = await startAfterFirstJoinFailure(1000);
    expect(actor.getSnapshot().context.retries).toBe(1);

    // Budget remains (1 < 2): a manual START retries immediately without waiting for retryDelay.
    actor.send({ type: "START" });
    await waitFor(actor, (s) => s.matches("streaming"));
    expect(getAttempts()).toBe(2);
    actor.stop();
  });

  test.each<{
    name: string;
    teardownEvent: RawGoLiveEvent;
    expectedFinalState: "idle" | "terminated";
    expectedTeardownReason?: "voiceDetached";
  }>([
    {
      name: "VOICE_TARGET_MOVED during teardown keeps the new target for the next join",
      teardownEvent: { type: "STOP" },
      expectedFinalState: "idle",
    },
    {
      name: "VOICE_TARGET_MOVED during a terminal teardown does not divert it from terminated",
      teardownEvent: { type: "STREAMER_VOICE_DETACHED", reason: "kicked" },
      expectedFinalState: "terminated",
      expectedTeardownReason: "voiceDetached",
    },
  ])(
    "$name",
    async ({ teardownEvent, expectedFinalState, expectedTeardownReason }) => {
      const { h, actor } = await startStreamingActor({ holdLeave: true });

      actor.send(teardownEvent);
      await waitFor(actor, (s) => s.matches("stopping"));

      // A move arriving mid-teardown must update the target without clobbering the in-flight teardownReason.
      actor.send({
        type: "VOICE_TARGET_MOVED",
        target: { guildId: "guild-1", channelId: "channel-9" },
      });
      expect(actor.getSnapshot().context.voiceTarget.channelId).toBe(
        "channel-9",
      );
      if (expectedTeardownReason !== undefined) {
        expect(actor.getSnapshot().context.teardownReason).toBe(
          expectedTeardownReason,
        );
      }

      h.gates.leave.resolve(true);
      await waitFor(actor, (s) => s.matches(expectedFinalState));
      expect(actor.getSnapshot().context.voiceTarget.channelId).toBe(
        "channel-9",
      );
      actor.stop();
    },
  );
});
