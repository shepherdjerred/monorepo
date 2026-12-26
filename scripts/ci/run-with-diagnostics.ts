#!/usr/bin/env bun
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { TaskDiagnostics } from "../lib/ci/task-diagnostics.ts";
import { startBenchmarkResources } from "./benchmark-resources.ts";

type Identity = Omit<
  TaskDiagnostics,
  "turbo" | "browserSelection" | "collectionFailed" | "testTimings" | "sccache"
>;

/**
 * Workflows that wrap their command here. `verify-extended` is the nightly
 * extended-tier run on main; it shares verify's diagnostics shape but never
 * the scratch benchmark resources, which stay verify-only below.
 */
const DIAGNOSTIC_WORKFLOWS = [
  "verify",
  "playwright-e2e",
  "playwright-apps-e2e",
  "playwright-media-e2e",
  "alert-dashboard-sqlite",
  "docker-e2e",
  "verify-extended",
  "verify-coverage-nightly",
  "verify-browser-coverage-nightly",
  "paper-smoke-nightly",
  "paper-e2e-nightly",
  "paper-full-nightly",
  "design-audit-nightly",
  "scout-design-audit-nightly",
] as const satisfies readonly Identity["workflow"][];

/** The workflow named on the command line, or undefined for anything else. */
function diagnosticWorkflow(
  value: string | undefined,
): Identity["workflow"] | undefined {
  return DIAGNOSTIC_WORKFLOWS.find((workflow) => workflow === value);
}

/** Keep this entrypoint dependency-free until the child has installed packages. */
export async function prepareDiagnostics(
  workflow: Identity["workflow"],
  root: string,
): Promise<Set<string>> {
  if (
    workflow === "playwright-e2e" ||
    workflow === "playwright-apps-e2e" ||
    workflow === "playwright-media-e2e"
  ) {
    await rm(path.join(root, "playwright-selection-report.json"), {
      force: true,
    });
  }
  try {
    return new Set(await readdir(path.join(root, ".turbo/runs")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return new Set();
    throw error;
  }
}

type DiagnosticsStage = "collect" | "publish" | "bootstrap";

/**
 * Lost diagnostics never change the step result, so this line is how they show.
 * Only the error name: messages can echo rejected environment values.
 */
function reportFailure(stage: DiagnosticsStage, name: string): void {
  console.error(`CI_DIAGNOSTICS_FAILED stage=${stage} error=${name}`);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

/** Benchmark runs exist to collect resource data, so losing it fails them. */
function stepExitCode(
  exitCode: number,
  resources: Identity["benchmarkResources"],
): number {
  return exitCode === 0 && resources?.collectionFailed === true ? 1 : exitCode;
}

async function publish(report: TaskDiagnostics): Promise<void> {
  const { writeJsonHandoff } = await import("../lib/ci/ci-handoff.ts");
  const signal = AbortSignal.timeout(60_000);
  await writeJsonHandoff(
    `diagnostics-${report.workflow}`,
    report,
    undefined,
    (request) => fetch(request, { signal }),
  );
}

/** Best effort: a missing or slow measurement never changes the step result. */
async function measureWorkspace(
  root: string,
): Promise<TaskDiagnostics["workspaceUsage"]> {
  try {
    const { collectWorkspaceUsage } =
      await import("../lib/ci/workspace-usage.ts");
    return await collectWorkspaceUsage(root);
  } catch {
    console.error("CI workspace usage measurement failed; omitted");
    return undefined;
  }
}

/** Best effort: per-suite JUnit timings never change the step result. */
async function measureTestTimings(
  root: string,
): Promise<TaskDiagnostics["testTimings"]> {
  try {
    const { collectTestTimings } =
      await import("../lib/ci/timings/test-timings.ts");
    return await collectTestTimings(root);
  } catch {
    console.error("CI test timing collection failed; omitted");
    return undefined;
  }
}

/** Best effort: collect `sccache --show-stats --stats-format=json` when `RUSTC_WRAPPER` is `sccache`. */
export async function measureSccache(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<unknown> {
  const wrapper = env["RUSTC_WRAPPER"]?.trim() ?? "";
  if (wrapper === "" || path.basename(wrapper) !== "sccache") {
    return undefined;
  }
  try {
    const { sanitizeSccacheStats } =
      await import("../lib/ci/task-diagnostics.ts");
    const child = Bun.spawn([wrapper, "--show-stats", "--stats-format=json"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...Bun.env, ...env },
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      child.kill();
    }, 5000);
    try {
      const [stdout, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        child.exited,
      ]);
      return exitCode === 0 && stdout.trim() !== ""
        ? sanitizeSccacheStats(JSON.parse(stdout))
        : undefined;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return undefined;
  }
}

/** Best effort: upload JUnit test cases and optional coverage to Test Engine. */
async function publishTestEngine(
  identity: Identity,
  root: string,
): Promise<void> {
  if (
    (Bun.env["TEST_ENGINE_INGEST_URL"]?.trim() ?? "") === "" &&
    (Bun.env["TEST_ENGINE_S3_ACCESS_KEY_ID"]?.trim() ?? "") === ""
  ) {
    return;
  }
  try {
    const { uploadToTestEngine } =
      await import("../lib/ci/test-engine-upload.ts");
    await uploadToTestEngine({ root, identity });
  } catch {
    console.error("Test Engine upload failed; omitted");
  }
}

export async function retainDiagnostics(
  identity: Identity,
  before: ReadonlySet<string>,
  root: string,
  upload: (report: TaskDiagnostics) => Promise<void> = publish,
): Promise<number> {
  let report: TaskDiagnostics;
  try {
    const { collectTaskDiagnostics } =
      await import("../lib/ci/task-diagnostics.ts");
    report = await collectTaskDiagnostics(identity, before, root);
  } catch (error) {
    reportFailure("collect", errorName(error));
    report = { ...identity, collectionFailed: true, turbo: [] };
  }
  const [testTimings, sccache] = await Promise.all([
    measureTestTimings(root),
    measureSccache(),
  ]);
  if (testTimings !== undefined) report = { ...report, testTimings };
  if (sccache !== undefined) report = { ...report, sccache };
  await publishTestEngine(identity, root);
  try {
    await upload(report);
    console.log(
      `CI task diagnostics: ci-handoff/${identity.pipeline}/diagnostics-${identity.workflow}.json`,
    );
  } catch (error) {
    reportFailure("publish", errorName(error));
  }
  return stepExitCode(identity.exitCode, report.benchmarkResources);
}

/** Bound the fresh-process transfer without writing either measured filesystem. */
export async function readDiagnosticInput(
  stream: ReadableStream<Uint8Array>,
): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1024 * 1024) {
        await reader.cancel();
        throw new Error("Diagnostic payload too large");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    reader.releaseLock();
  }
}

async function retainFromArgs(args: string[]): Promise<number> {
  try {
    const { z } = await import("zod");
    const { TaskDiagnosticsSchema } =
      await import("../lib/ci/task-diagnostics.ts");
    let identity: unknown;
    let previous: string[];
    if (args[0] === "--retain-stdin") {
      const payload = z
        .object({ identity: z.unknown(), previous: z.array(z.string()) })
        .parse(JSON.parse(await readDiagnosticInput(Bun.stdin.stream())));
      identity = payload.identity;
      previous = payload.previous;
    } else {
      identity = JSON.parse(args[1] ?? "null");
      previous = z.array(z.string()).parse(JSON.parse(args[2] ?? "null"));
    }
    const parsed = TaskDiagnosticsSchema.omit({
      turbo: true,
      browserSelection: true,
      collectionFailed: true,
      workspaceUsage: true,
      testTimings: true,
      sccache: true,
    }).parse(identity);
    const root = process.cwd();
    const workspaceUsage = await measureWorkspace(root);
    return await retainDiagnostics(
      workspaceUsage === undefined ? parsed : { ...parsed, workspaceUsage },
      new Set(previous),
      root,
    );
  } catch (error) {
    // The parent ignores this status and keeps the command's own.
    reportFailure("bootstrap", errorName(error));
    return 1;
  }
}

async function scratchResources(workflow: string, commit: string) {
  if (Bun.env["CI_BENCHMARK_FEATURE"] !== "scratch") return;
  const variant = Bun.env["CI_BENCHMARK_VARIANT"];
  if (
    workflow !== "verify" ||
    Bun.env["CI_BENCHMARK_SOURCE"] !== commit ||
    Bun.env["CI_BENCHMARK_PROFILE"] !== "verify" ||
    (variant !== "baseline" && variant !== "candidate")
  )
    throw new Error("Invalid scratch benchmark resource request");
  return startBenchmarkResources(variant);
}

function invocation(args: string[]): {
  workflow: Identity["workflow"];
  pipeline: string;
  commit: string;
  command: string[];
} {
  const [candidate, separator, ...command] = args;
  const workflow = diagnosticWorkflow(candidate);
  if (separator !== "--" || workflow === undefined || command.length === 0) {
    throw new Error(
      `Usage: run-with-diagnostics.ts ${DIAGNOSTIC_WORKFLOWS.join("|")} -- <command> [args]`,
    );
  }
  const pipeline = Bun.env["CI_PIPELINE_NUMBER"] ?? "";
  const commit = Bun.env["CI_COMMIT_SHA"] ?? "";
  if (!/^\d+$/u.test(pipeline) || !/^[a-f\d]{40}$/u.test(commit)) {
    throw new Error(
      "CI task diagnostics require a pipeline number and full commit SHA",
    );
  }
  return { workflow, pipeline, commit, command };
}

async function main(args: string[]): Promise<number> {
  if (args[0] === "--retain" || args[0] === "--retain-stdin")
    return retainFromArgs(args);
  const { workflow, pipeline, commit, command } = invocation(args);
  const root = process.cwd();
  const before = await prepareDiagnostics(workflow, root);
  const resources = await scratchResources(workflow, commit);
  const startedAt = Date.now();
  let child: Bun.Subprocess<"inherit" | Blob, "inherit", "inherit">;
  try {
    child = Bun.spawn(command, {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: { ...Bun.env },
      windowsHide: true,
    });
  } catch (error) {
    await resources?.finish();
    throw error;
  }
  const interrupt = () => {
    child.kill("SIGINT");
  };
  const terminate = () => {
    child.kill("SIGTERM");
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  let commandExitCode: number | undefined;
  try {
    const exitCode = await child.exited;
    commandExitCode = exitCode;
    const finishedAt = Date.now();
    const benchmarkResources = await resources?.finish();
    // A pipe avoids argv limits and retains ENOSPC evidence even when the
    // baseline workspace or candidate tmpfs cannot allocate transfer files.
    const payload = new Blob([
      JSON.stringify({
        identity: {
          version: 1,
          workflow,
          pipeline,
          commit,
          startedAt,
          finishedAt,
          exitCode,
          ...(benchmarkResources === undefined ? {} : { benchmarkResources }),
        } satisfies Identity,
        previous: [...before],
      }),
    ]);
    // Bun caches missing package resolution before the child installs the
    // workspace. A fresh process can resolve those newly installed packages.
    child = Bun.spawn(
      [process.execPath, "--no-install", import.meta.path, "--retain-stdin"],
      {
        stdin: payload,
        stdout: "inherit",
        stderr: "inherit",
        env: { ...Bun.env },
        windowsHide: true,
      },
    );
    await child.exited;
    // A killed process cannot report its own failure.
    if (child.signalCode !== null)
      reportFailure("bootstrap", String(child.signalCode));
    return stepExitCode(exitCode, benchmarkResources);
  } catch (error) {
    reportFailure("bootstrap", errorName(error));
    // Without a command status there is nothing to preserve.
    return commandExitCode ?? 1;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
    await resources?.finish();
  }
}

if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2));
