import { expect, test, vi } from "vitest";
import { runVerifySteps, waitForChild } from "./steps.ts";

test("forwards both signals only until the child exits", async () => {
  const signals = ["SIGINT", "SIGTERM"] as const;
  const before = signals.map((signal) => process.listeners(signal));
  const kill = vi.fn();
  const result = waitForChild({ kill, exited: Promise.resolve(23) });
  // Invoke just the handlers added by this call, never signal the test runner.
  for (const [index, signal] of signals.entries()) {
    const added = process
      .listeners(signal)
      .filter((listener) => !before[index]?.includes(listener));
    expect(added).toHaveLength(1);
    for (const listener of added) listener(signal);
  }
  expect(await result).toBe(23);
  expect(kill.mock.calls).toEqual([["SIGINT"], ["SIGTERM"]]);
  expect(signals.map((signal) => process.listeners(signal))).toEqual(before);
});

test("removes both handlers even when the wait rejects", async () => {
  const interrupt = process.listeners("SIGINT");
  const terminate = process.listeners("SIGTERM");
  const exited = Promise.reject(new Error("child lost"));
  await expect(waitForChild({ kill: vi.fn(), exited })).rejects.toThrow(
    "child lost",
  );
  expect(process.listeners("SIGINT")).toEqual(interrupt);
  expect(process.listeners("SIGTERM")).toEqual(terminate);
});

const readers =
  "bun --no-install scripts/checks/turbo/check-undeclared-readers.ts";
const copies = "bun --no-install scripts/checks/dockerfile-workspace-copies.ts";
const graph = "Turbo and unhashed reads";
const tokens =
  "bun --no-install run --cwd packages/scout-for-lol/packages/design-audit check:tokens";
const analytics = "bun --no-install run check-analytics-sites";
const health =
  "bun --no-install scripts/checks/site-health/check-site-health.ts";

async function trace(failFast: string | undefined, failure?: string) {
  const steps: string[] = [];
  const run = (step: string) => {
    steps.push(step);
    return Promise.resolve(step === failure ? 23 : 0);
  };
  const exit = await runVerifySteps(
    { CI_VERIFY_FAIL_FAST: failFast },
    () => run(graph),
    (command) => run(command.join(" ")),
  );
  return { steps, exit };
}

test("a train runs each independent check once before Turbo", async () => {
  expect(await trace("1")).toEqual({
    steps: [analytics, readers, copies, graph, tokens, health],
    exit: 0,
  });
});

test.each([
  [analytics, [analytics]],
  [readers, [analytics, readers]],
  [copies, [analytics, readers, copies]],
  [graph, [analytics, readers, copies, graph]],
  [tokens, [analytics, readers, copies, graph, tokens]],
  [health, [analytics, readers, copies, graph, tokens, health]],
] as const)(
  "a train stops with the original exit code on %s",
  async (failure, steps) => {
    expect(await trace("1", failure)).toEqual({ steps, exit: 23 });
  },
);

test.each([undefined, "0"])(
  "other runs keep the original order (fail fast %s)",
  async (flag) => {
    expect(await trace(flag)).toEqual({
      steps: [graph, readers, tokens, copies, analytics, health],
      exit: 0,
    });
    expect(await trace(flag, graph)).toEqual({ steps: [graph], exit: 23 });
  },
);
