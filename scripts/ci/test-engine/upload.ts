#!/usr/bin/env bun

import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  CoverageScopeSchema,
  TestClassSchema,
} from "../../../packages/test-engine/src/shared/ingest-schema.ts";
import {
  EvalUploadPayloadSchema,
  resolveLocalGitContext,
  uploadEvalToTestEngine,
} from "../../lib/ci/test-engine-eval-upload.ts";
import type { TestEngineFetch } from "../../lib/ci/test-engine-s3.ts";
import { uploadToTestEngine } from "../../lib/ci/test-engine-upload.ts";

const USAGE = `Upload local test/coverage results or an eval report to Test Engine.

Local test & coverage upload (trigger="local"):
  bun scripts/ci/test-engine/upload.ts \\
    --workflow <name> \\
    --class <unit|integration|browser|e2e|smoke|design-audit> \\
    [--junit-dir <dir>] \\
    [--coverage-dir <dir>] \\
    [--coverage-scope <unit|browser|extended>] \\
    [--duration-ms <ms>] \\
    [--exit-code <n>] \\
    [--root <dir>]

Eval upload (POST /api/ingest/eval):
  bun scripts/ci/test-engine/upload.ts \\
    --eval <payload.json|-> \\
    [--raw-artifact <report.json>] \\
    [--root <dir>]

Environment:
  TEST_ENGINE_INGEST_URL    e.g. https://tests.tailnet-1a49.ts.net
  TEST_ENGINE_INGEST_TOKEN  Bearer token (required for authenticated endpoints)
`;

export type RunCliOptions = {
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: TestEngineFetch | undefined;
  readonly stdinText?: string | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
};

async function readEvalSource(
  evalArg: string,
  stdinText: string | undefined,
): Promise<string> {
  if (evalArg === "-") {
    return stdinText ?? (await new Response(Bun.stdin.stream()).text());
  }
  return await Bun.file(path.resolve(evalArg)).text();
}

async function runEvalMode(input: {
  readonly evalArg: string;
  readonly rawArtifactPath: string | undefined;
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetchImpl?: TestEngineFetch | undefined;
  readonly stdinText?: string | undefined;
  readonly stdout: (line: string) => void;
}): Promise<number> {
  const rawPayload = await readEvalSource(input.evalArg, input.stdinText);
  const payload = EvalUploadPayloadSchema.parse(JSON.parse(rawPayload));
  const rawArtifactJson =
    input.rawArtifactPath === undefined
      ? undefined
      : await Bun.file(path.resolve(input.rawArtifactPath)).text();
  const rawArtifactFilename =
    input.rawArtifactPath === undefined
      ? undefined
      : path.basename(input.rawArtifactPath);
  const result = await uploadEvalToTestEngine({
    payload,
    rawArtifactJson,
    rawArtifactFilename,
    cwd: input.root,
    env: input.env,
    fetchImpl: input.fetchImpl,
  });
  input.stdout(JSON.stringify(result));
  return 0;
}

async function withStagedReportRoot<T>(
  input: {
    readonly root: string;
    readonly junitDir: string | undefined;
    readonly coverageDir: string | undefined;
  },
  run: (effectiveRoot: string) => Promise<T>,
): Promise<T> {
  if (input.junitDir === undefined && input.coverageDir === undefined) {
    return await run(input.root);
  }
  const staged = await mkdtemp(path.join(os.tmpdir(), "test-engine-upload-"));
  try {
    const reportsDir = path.join(staged, ".ci-reports");
    await mkdir(reportsDir, { recursive: true });
    const junitSource = path.resolve(
      input.junitDir ?? path.join(input.root, ".ci-reports", "junit"),
    );
    await symlink(junitSource, path.join(reportsDir, "junit"));
    if (input.coverageDir !== undefined) {
      await mkdir(path.join(reportsDir, "coverage"), { recursive: true });
      await symlink(
        path.resolve(input.coverageDir),
        path.join(reportsDir, "coverage", "raw"),
      );
    }
    return await run(staged);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

function parseNonNegativeInt(
  raw: string | undefined,
  flag: string,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || String(parsed) !== raw.trim()) {
    throw new Error(`${flag} must be a non-negative integer, got "${raw}"`);
  }
  return parsed;
}

export async function runUploadCli(options: RunCliOptions): Promise<number> {
  const stdout =
    options.stdout ??
    ((line: string) => {
      process.stdout.write(`${line}\n`);
    });
  const env = options.env ?? Bun.env;
  const { values } = parseArgs({
    args: [...options.args],
    options: {
      eval: { type: "string" },
      "raw-artifact": { type: "string" },
      workflow: { type: "string" },
      class: { type: "string" },
      "junit-dir": { type: "string" },
      "coverage-dir": { type: "string" },
      "coverage-scope": { type: "string" },
      "duration-ms": { type: "string" },
      "exit-code": { type: "string" },
      root: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    stdout(USAGE);
    return 0;
  }

  const root = path.resolve(values.root ?? process.cwd());
  if (values.eval !== undefined) {
    return await runEvalMode({
      evalArg: values.eval,
      rawArtifactPath: values["raw-artifact"],
      root,
      env,
      fetchImpl: options.fetchImpl,
      stdinText: options.stdinText,
      stdout,
    });
  }

  const workflow = values.workflow?.trim() ?? "";
  if (workflow === "") {
    throw new Error("Either --eval or --workflow and --class must be provided");
  }
  const testClass = TestClassSchema.parse(values.class);
  const coverageScope =
    values["coverage-scope"] === undefined
      ? undefined
      : CoverageScopeSchema.parse(values["coverage-scope"]);
  const durationMs = parseNonNegativeInt(
    values["duration-ms"],
    "--duration-ms",
    0,
  );
  const exitCode = parseNonNegativeInt(values["exit-code"], "--exit-code", 0);
  const git = await resolveLocalGitContext(root, env);
  const finishedAt = Date.now();
  const startedAt = Math.max(0, finishedAt - durationMs);
  const pipeline = String(Math.floor(finishedAt / 1000));

  const result = await withStagedReportRoot(
    {
      root,
      junitDir: values["junit-dir"],
      coverageDir: values["coverage-dir"],
    },
    async (effectiveRoot) =>
      await uploadToTestEngine({
        root: effectiveRoot,
        identity: {
          workflow,
          pipeline,
          commit: git.commitSha,
          startedAt,
          finishedAt,
          exitCode,
          testClass,
          trigger: "local",
          coverageScope,
        },
        env: {
          ...env,
          CI_COMMIT_SHA: git.commitSha,
          CI_COMMIT_BRANCH: git.branch,
          CI_PIPELINE_EVENT: "local",
          CI_PIPELINE_NUMBER: pipeline,
        },
        fetchImpl: options.fetchImpl,
      }),
  );

  stdout(JSON.stringify(result));
  return 0;
}

if (import.meta.main) {
  process.exitCode = await runUploadCli({ args: Bun.argv.slice(2) });
}
