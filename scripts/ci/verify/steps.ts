export async function waitForChild(
  child: Pick<Bun.Subprocess, "kill" | "exited">,
) {
  const forwardInterrupt = (): void => {
    child.kill("SIGINT");
  };
  const forwardTerminate = (): void => {
    child.kill("SIGTERM");
  };
  process.on("SIGINT", forwardInterrupt);
  process.on("SIGTERM", forwardTerminate);
  try {
    return await child.exited;
  } finally {
    process.off("SIGINT", forwardInterrupt);
    process.off("SIGTERM", forwardTerminate);
  }
}

export type Check = (command: string[]) => Promise<number>;

/** Trains can fail before the full graph. Site analytics and Dockerfile
 * checks read source. The reader check gets its own dry-run inventory. */
export async function runVerifySteps(
  environment: Readonly<Record<string, string | undefined>>,
  graphAndInputs: () => Promise<number>,
  check: Check,
): Promise<number> {
  const bun =
    (...args: string[]) =>
    () =>
      check(["bun", "--no-install", ...args]);
  const readers = bun("scripts/checks/turbo/check-undeclared-readers.ts");
  const copies = bun("scripts/checks/dockerfile-workspace-copies.ts");
  const analytics = bun("run", "check-analytics-sites");
  const tokens = bun(
    "run",
    "--cwd",
    "packages/scout-for-lol/packages/design-audit",
    "check:tokens",
  );
  const steps =
    environment["CI_VERIFY_FAIL_FAST"] === "1"
      ? [analytics, readers, copies, graphAndInputs, tokens]
      : [graphAndInputs, readers, tokens, copies, analytics];
  steps.push(bun("scripts/checks/site-health/check-site-health.ts"));
  for (const step of steps) {
    const code = await step();
    if (code !== 0) return code;
  }
  return 0;
}
