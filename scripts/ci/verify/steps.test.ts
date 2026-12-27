import { expect, test } from "vitest";
import { runVerifySteps } from "./steps.ts";

const readers =
  "bun --no-install scripts/checks/turbo/check-undeclared-readers.ts";
const copies = "bun --no-install scripts/checks/dockerfile-workspace-copies.ts";
const graph = "Turbo and unhashed reads";
const tokens =
  "bun --no-install run --cwd packages/scout-for-lol/packages/design-audit check:tokens";
const analytics = "bun --no-install scripts/checks/check-analytics-sites.ts";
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

test("a multi-member train runs each independent check once before Turbo", async () => {
  expect(await trace("1")).toEqual({
    steps: [readers, copies, graph, tokens, analytics, health],
    exit: 0,
  });
});

test.each([
  [readers, [readers]],
  [copies, [readers, copies]],
  [graph, [readers, copies, graph]],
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
