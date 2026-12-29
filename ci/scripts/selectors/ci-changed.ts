import {
  FixedCorpusConfigurationError,
  fixedCorpusForcesLane,
  selectorPathsForLane,
} from "../migration-core.ts";
import { ensureAncestor } from "./ensure-ancestor.ts";

/**
 * Lane decisions are printed rather than recorded, which is what a reader of
 * a step log actually needs.
 */

async function execute(
  command: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string }> {
  const process = Bun.spawn([...command], {
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const stdout = await new Response(process.stdout).text();
  return { exitCode: await process.exited, stdout };
}

/** Compare both files in both revisions, even when only one path matched.
 * A candidate digest still triggers both archives in the publication step. */
async function onlyScoutChecks(
  paths: readonly string[],
  base: string,
  run: typeof execute,
): Promise<boolean> {
  if (
    paths.length === 0 ||
    !paths.every((path) => path === "package.json" || path === "turbo.json")
  )
    return false;
  const { onlyScoutGateChanges } =
    await import("../selection/playwright-gate-inputs.ts");
  const read = async (revision: string, path: string) => {
    const result = await run(["git", "show", revision + ":" + path]);
    if (result.exitCode !== 0)
      throw new Error("Cannot read " + path + " at " + revision);
    return result.stdout;
  };
  const configuration = async (revision: string) => ({
    manifest: await read(revision, "package.json"),
    turbo: await read(revision, "turbo.json"),
  });
  return onlyScoutGateChanges(
    await configuration(base),
    await configuration("HEAD"),
  );
}

async function matchingPaths(
  paths: readonly string[],
  base: string,
  scoutPush: boolean,
  run: typeof execute,
): Promise<string[]> {
  const changed = await run([
    "git",
    "diff",
    "--name-only",
    ...(scoutPush ? ["--no-renames", "-z"] : []),
    base,
    "HEAD",
    "--",
    ...paths,
  ]);
  if (changed.exitCode !== 0)
    throw new Error(`git diff exited ${changed.exitCode.toString()}`);
  return scoutPush
    ? changed.stdout.split("\0").filter(Boolean)
    : changed.stdout.trim().split("\n").filter(Boolean);
}

async function selectImages(
  base: string,
  run: typeof execute,
): Promise<number> {
  const selection = await run([
    "bun",
    "--no-install",
    "ci/scripts/selectors/select-image-targets.ts",
    "--base",
    base,
    "--reasons-out",
    "image-selection-report.json",
  ]);
  if (selection.exitCode !== 0) throw new Error("image selector failed");
  const targets = selection.stdout.trim();
  if (targets === "[]") {
    console.log(`images: unchanged since ${base}; skipping`);
    return 78;
  }
  console.log(`images: selected targets ${targets}`);
  return 0;
}

async function selectLane(
  lane: string | undefined,
  environment: Environment,
  run: typeof execute,
): Promise<number> {
  if (lane === undefined || lane.length === 0) {
    console.error("Usage: ci-changed.ts <lane>");
    return 0;
  }
  if (fixedCorpusForcesLane(lane, environment)) {
    console.log(`${lane}: fixed CI I/O corpus requested; running`);
    return 0;
  }
  // The configuration extension resolves the last green main commit and writes
  // it into every step's environment, so there is nothing to look up here. An
  // absent base means the extension could not resolve one, and the lane runs.
  const base = environment["CI_CHANGED_BASE"];
  if (base === undefined || base.length === 0) {
    console.log(`${lane}: no CI_CHANGED_BASE; running`);
    return 0;
  }
  if (
    !(await ensureAncestor(
      base,
      "HEAD",
      run,
      environment["CI_PIPELINE_EVENT"] === "push" ||
        environment["CI_PIPELINE_EVENT"] === "manual",
    ))
  ) {
    console.log(`${lane}: selector base ${base} invalid; running`);
    return 0;
  }
  if (lane === "images") return selectImages(base, run);
  const paths = selectorPathsForLane(lane);
  if (paths === undefined) {
    console.error(`WARN: unknown CI selector lane ${lane}; running it`);
    return 0;
  }
  const scoutPush =
    lane === "site-scout" && environment["CI_PIPELINE_EVENT"] === "push";
  const changedFiles = await matchingPaths(paths, base, scoutPush, run);
  if (changedFiles.length === 0) {
    console.log(`${lane}: unchanged since ${base}; skipping`);
    return 78;
  }
  if (scoutPush && (await onlyScoutChecks(changedFiles, base, run))) {
    console.log(
      `${lane}: only standalone CI checks changed since ${base}; skipping source rebuild`,
    );
    return 78;
  }
  console.log(
    `${lane}: ${changedFiles.length.toString()} matching change(s) since ${base}: ${changedFiles.slice(0, 3).join(" ")}; running`,
  );
  return 0;
}

type Environment = Readonly<Record<string, string | undefined>>;

export async function changedLaneExit(
  lane: string | undefined,
  environment: Environment,
  run: typeof execute = execute,
): Promise<number> {
  try {
    return await selectLane(lane, environment, run);
  } catch (error) {
    if (error instanceof FixedCorpusConfigurationError) {
      throw error;
    }
    console.error(
      "WARN: CI change selector failed for %s; running lane",
      lane ?? "unknown",
      error,
    );
    return 0;
  }
}

if (import.meta.main) {
  process.exitCode = await changedLaneExit(Bun.argv[2], Bun.env);
}
