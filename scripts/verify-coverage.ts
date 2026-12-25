/**
 * Runs the workspace test suite with coverage enabled (`CI_COLLECT_COVERAGE=1`),
 * writing raw LCOV / Go / Cobertura artifacts under `.ci-reports/coverage/raw/`.
 *
 * Coverage never runs on pull requests or `main` pushes: run this locally with
 * `--filter=...` for affected workspaces, or uncached across the full repo in
 * the nightly `verify-coverage-nightly` pipeline.
 *
 * After the run, every workspace in `.coverage-baseline.json` is checked on its
 * merged report (scripts/tools/coverage-ratchet.ts). An unfiltered run
 * requires every listed workspace's reports; a filtered run checks only the
 * listed workspaces it ran.
 */
import path from "node:path";
import { checkCoverageRatchet } from "./tools/coverage-ratchet.ts";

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

async function runCoverageTurbo(
  forwardedArgs: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): Promise<number> {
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

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<number> {
  const forwardedArgs = argv.filter((argument) => argument !== "--");
  const startedAt = Date.now();
  const turboExitCode = await runCoverageTurbo(forwardedArgs, environment);
  const ratchet = await checkCoverageRatchet({
    repositoryRoot: path.resolve(import.meta.dir, ".."),
    sinceMs: startedAt,
    requireAll: !isScopedRun(forwardedArgs) && turboExitCode === 0,
  });
  for (const message of ratchet.messages) console.log(`coverage: ${message}`);
  if (ratchet.failed.length > 0) {
    console.log(ratchetFailureLine(ratchet.failed));
  }
  return coverageExitCode(turboExitCode, ratchet.ok);
}

/** Whether Turbo was asked to run only some workspaces. */
export function isScopedRun(forwardedArgs: readonly string[]): boolean {
  return forwardedArgs.some(
    (argument) =>
      argument === "-F" ||
      argument.startsWith("--filter") ||
      argument.startsWith("--affected"),
  );
}

/**
 * Names the failed workspaces the way Turbo's summary names failed tasks. The
 * nightly's issue lists every task on a `Failed:` line of this log
 * (`parseTurboSummary` in packages/temporal/src/activities/maintenance/ci-extended-verify/evidence.ts).
 */
export function ratchetFailureLine(packages: readonly string[]): string {
  return ` Failed:    ${packages.map((name) => `${name}#coverage-ratchet`).join(", ")}`;
}

/** Turbo's failure wins; otherwise the ratchet decides. */
export function coverageExitCode(
  turboExitCode: number,
  ratchetOk: boolean,
): number {
  if (turboExitCode !== 0) return turboExitCode;
  return ratchetOk ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main();
