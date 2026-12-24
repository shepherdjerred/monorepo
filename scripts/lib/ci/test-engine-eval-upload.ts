import { z } from "zod";
import {
  nonEmpty,
  putS3Object,
  resolveS3Config,
  type TestEngineFetch,
} from "./test-engine-s3.ts";
import {
  discardBody,
  ingestResponseFailure,
  logTestEngineFailure,
  receiveResponse,
} from "./test-engine/failure.ts";

const EVAL_INGEST_TIMEOUT_MS = 15_000;

const NonEmptyText = z.string().min(1);
const NonNegativeDuration = z.number().int().nonnegative();

export const EvalCadenceInputSchema = z.enum(["scheduled", "manual"]);
export const EvalStatusInputSchema = z.enum(["passed", "failed", "degraded"]);
export const EvalComparatorInputSchema = z.enum(["gte", "lte", "eq"]);
export const EvalCaseStatusInputSchema = z.enum([
  "passed",
  "failed",
  "skipped",
]);

export const EvalMetricInputSchema = z.object({
  name: NonEmptyText,
  value: z.number(),
  unit: NonEmptyText.optional(),
  threshold: z.number().optional(),
  comparator: EvalComparatorInputSchema.optional(),
  passed: z.boolean(),
});

export const EvalCaseInputSchema = z.object({
  caseName: NonEmptyText,
  status: EvalCaseStatusInputSchema,
  score: z.number().optional(),
  durationMs: NonNegativeDuration,
  detail: z.string().optional(),
});

export const EvalUploadPayloadSchema = z.object({
  suite: NonEmptyText,
  workspace: NonEmptyText,
  cadence: EvalCadenceInputSchema,
  target: NonEmptyText.optional(),
  commitSha: NonEmptyText.optional(),
  branch: NonEmptyText.optional(),
  status: EvalStatusInputSchema,
  primaryMetricName: NonEmptyText,
  primaryMetricValue: z.number(),
  primaryMetricUnit: NonEmptyText.optional(),
  primaryThreshold: z.number().optional(),
  durationMs: NonNegativeDuration,
  startedAt: z.iso.datetime({ offset: true }).optional(),
  metrics: z.array(EvalMetricInputSchema).default([]),
  cases: z.array(EvalCaseInputSchema).default([]),
});

export type EvalMetricInput = z.input<typeof EvalMetricInputSchema>;
export type EvalCaseInput = z.input<typeof EvalCaseInputSchema>;
export type EvalUploadPayload = z.input<typeof EvalUploadPayloadSchema>;

export type UploadEvalOptions = {
  readonly payload: EvalUploadPayload;
  readonly rawArtifactJson?: string | undefined;
  readonly rawArtifactFilename?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: TestEngineFetch | undefined;
};

export type UploadEvalResult = {
  readonly skipped: boolean;
  readonly s3Uploaded: boolean;
  readonly ingestPosted: boolean;
  readonly s3Prefix: string | null;
  readonly evalRunId: string | undefined;
};

function sanitizePathSegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
}

async function runGitQuery(
  args: readonly string[],
  cwd: string,
): Promise<string | undefined> {
  try {
    const child = Bun.spawn(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const stdout = await new Response(child.stdout).text();
    return (await child.exited) === 0 ? nonEmpty(stdout) : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveLocalGitContext(
  cwd: string = process.cwd(),
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<{ readonly commitSha: string; readonly branch: string }> {
  const [gitSha, gitBranch] = await Promise.all([
    runGitQuery(["rev-parse", "HEAD"], cwd),
    runGitQuery(["rev-parse", "--abbrev-ref", "HEAD"], cwd),
  ]);
  const commitSha = nonEmpty(env["CI_COMMIT_SHA"]) ?? gitSha ?? "unknown";
  const branch =
    nonEmpty(env["CI_COMMIT_BRANCH"]) ??
    (gitBranch !== undefined && gitBranch !== "HEAD" ? gitBranch : undefined) ??
    "main";
  return { commitSha, branch };
}

function buildEvalS3Prefix(
  suite: string,
  startedAt: string,
  commitSha: string,
): string {
  const safeSuite = sanitizePathSegment(suite) || "eval";
  const stamp = startedAt
    .replaceAll(/[-:]/gu, "")
    .replace(/\.\d+Z$/u, "Z")
    .replace("T", "-");
  const shortSha = sanitizePathSegment(commitSha.slice(0, 12)) || "local";
  return `evals/${safeSuite}/${stamp}-${shortSha}`;
}

async function uploadEvalArtifactToS3(input: {
  readonly suite: string;
  readonly startedAt: string;
  readonly commitSha: string;
  readonly rawArtifactJson: string;
  readonly rawArtifactFilename?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetchImpl: TestEngineFetch;
}): Promise<string | null> {
  const s3Config = resolveS3Config(input.env);
  if (s3Config === undefined) return null;
  const prefix = buildEvalS3Prefix(
    input.suite,
    input.startedAt,
    input.commitSha,
  );
  const filename =
    sanitizePathSegment(input.rawArtifactFilename ?? "report.json") ||
    "report.json";
  try {
    const gzipped = Bun.gzipSync(Buffer.from(input.rawArtifactJson, "utf8"));
    await putS3Object({
      config: s3Config,
      key: `${prefix}/${filename}.gz`,
      body: gzipped,
      contentType: "application/gzip",
      fetchImpl: input.fetchImpl,
    });
    return prefix;
  } catch (error) {
    const target = `s3://${s3Config.bucket}/${prefix}/`;
    logTestEngineFailure(`eval S3 upload to ${target}`, error);
    return null;
  }
}

async function postEvalIngest(input: {
  readonly ingestUrl: string;
  readonly token: string | undefined;
  readonly body: Record<string, unknown>;
  readonly fetchImpl: TestEngineFetch;
}): Promise<{
  readonly posted: boolean;
  readonly evalRunId: string | undefined;
}> {
  const endpoint = `${input.ingestUrl.replace(/\/+$/u, "")}/api/ingest/eval`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(input.token === undefined
      ? {}
      : { Authorization: `Bearer ${input.token}` }),
  };
  try {
    const response = await receiveResponse(
      input.fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(input.body),
        signal: AbortSignal.timeout(EVAL_INGEST_TIMEOUT_MS),
      }),
    );
    if (!response.ok) {
      await discardBody(response);
      throw ingestResponseFailure(response.status);
    }
    const text = await receiveResponse(response.text());
    try {
      const parsed = z
        .object({ evalRunId: z.string().min(1) })
        .safeParse(JSON.parse(text));
      return {
        posted: true,
        evalRunId: parsed.success ? parsed.data.evalRunId : undefined,
      };
    } catch {
      return { posted: true, evalRunId: undefined };
    }
  } catch (error) {
    logTestEngineFailure("eval ingest POST to /api/ingest/eval", error);
    return { posted: false, evalRunId: undefined };
  }
}

/**
 * Best-effort upload of an eval run summary (and optional gzipped raw JSON
 * report to SeaweedFS S3) to Test Engine's `POST /api/ingest/eval`.
 * Never throws: callers should never fail an eval or refresh because Test
 * Engine is unconfigured or unreachable.
 */
export async function uploadEvalToTestEngine(
  options: UploadEvalOptions,
): Promise<UploadEvalResult> {
  const env = options.env ?? Bun.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const ingestUrl = nonEmpty(env["TEST_ENGINE_INGEST_URL"]);
  const hasS3 = resolveS3Config(env) !== undefined;

  if (ingestUrl === undefined && !hasS3) {
    return {
      skipped: true,
      s3Uploaded: false,
      ingestPosted: false,
      s3Prefix: null,
      evalRunId: undefined,
    };
  }

  const parsed = EvalUploadPayloadSchema.parse(options.payload);
  const git =
    parsed.commitSha !== undefined && parsed.branch !== undefined
      ? { commitSha: parsed.commitSha, branch: parsed.branch }
      : await resolveLocalGitContext(options.cwd, env);
  const commitSha = parsed.commitSha ?? git.commitSha;
  const branch = parsed.branch ?? git.branch;
  const startedAt = parsed.startedAt ?? new Date().toISOString();

  const s3Prefix =
    options.rawArtifactJson === undefined
      ? null
      : await uploadEvalArtifactToS3({
          suite: parsed.suite,
          startedAt,
          commitSha,
          rawArtifactJson: options.rawArtifactJson,
          rawArtifactFilename: options.rawArtifactFilename,
          env,
          fetchImpl,
        });

  if (ingestUrl === undefined) {
    return {
      skipped: false,
      s3Uploaded: s3Prefix !== null,
      ingestPosted: false,
      s3Prefix,
      evalRunId: undefined,
    };
  }

  const postResult = await postEvalIngest({
    ingestUrl,
    token: nonEmpty(env["TEST_ENGINE_INGEST_TOKEN"]),
    body: {
      suite: parsed.suite,
      workspace: parsed.workspace,
      cadence: parsed.cadence,
      ...(parsed.target === undefined ? {} : { target: parsed.target }),
      commitSha,
      branch,
      status: parsed.status,
      primaryMetricName: parsed.primaryMetricName,
      primaryMetricValue: parsed.primaryMetricValue,
      ...(parsed.primaryMetricUnit === undefined
        ? {}
        : { primaryMetricUnit: parsed.primaryMetricUnit }),
      ...(parsed.primaryThreshold === undefined
        ? {}
        : { primaryThreshold: parsed.primaryThreshold }),
      durationMs: parsed.durationMs,
      startedAt,
      s3Prefix,
      metrics: parsed.metrics,
      cases: parsed.cases,
    },
    fetchImpl,
  });

  return {
    skipped: false,
    s3Uploaded: s3Prefix !== null,
    ingestPosted: postResult.posted,
    s3Prefix,
    evalRunId: postResult.evalRunId,
  };
}
