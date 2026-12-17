/**
 * Runs the workspace test suite with coverage enabled (`CI_COLLECT_COVERAGE=1`),
 * writing raw LCOV / Go / Cobertura artifacts under `.ci-reports/coverage/raw/`.
 *
 * Coverage never runs on pull requests or `main` pushes: run this locally with
 * `--filter=...` for affected workspaces, or uncached across the full repo in
 * the nightly `verify-coverage-nightly` pipeline.
 */
export const COVERAGE_TASK = "test:ci";
export const COVERAGE_CONCURRENCY = 4;
export const COVERAGE_VITEST_MAX_WORKERS = 2;

export function coverageTurboCommand(
  forwardedArgs: readonly string[],
): string[] {
  const hasConcurrencyOverride = forwardedArgs.some(
    (argument) =>
      argument === "--concurrency" || argument.startsWith("--concurrency="),
  );
  const hasForce = forwardedArgs.some(
    (argument) => argument === "--force" || argument.startsWith("--force="),
  );
  return [
    "bun",
    "x",
    "--no-install",
    "turbo",
    "run",
    COVERAGE_TASK,
    "--continue",
    ...(hasForce ? [] : ["--force"]),
    ...(hasConcurrencyOverride
      ? []
      : [`--concurrency=${String(COVERAGE_CONCURRENCY)}`]),
    ...forwardedArgs,
  ];
}

export function coverageEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return {
    ...environment,
    CI_COLLECT_COVERAGE: "1",
    CI_VITEST_MAX_WORKERS:
      environment["CI_VITEST_MAX_WORKERS"] ??
      String(COVERAGE_VITEST_MAX_WORKERS),
  };
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<number> {
  const forwardedArgs = argv.filter((argument) => argument !== "--");
  const turbo = Bun.spawn(coverageTurboCommand(forwardedArgs), {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: coverageEnvironment(environment),
    windowsHide: true,
  });
  const forwardInterrupt = (): void => {
    turbo.kill("SIGINT");
  };
  const forwardTerminate = (): void => {
    turbo.kill("SIGTERM");
  };
  process.on("SIGINT", forwardInterrupt);
  process.on("SIGTERM", forwardTerminate);
  try {
    return await turbo.exited;
  } finally {
    process.off("SIGINT", forwardInterrupt);
    process.off("SIGTERM", forwardTerminate);
  }
}

if (import.meta.main) process.exitCode = await main();
