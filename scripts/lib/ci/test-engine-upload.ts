import path from "node:path";
import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";
import { parseCoverage } from "../../../packages/test-engine/src/shared/coverage-parser.ts";
import {
  IngestRunPayloadSchema,
  type CoverageFormat,
  type IngestCoverage,
  type IngestRunPayload,
  type IngestTestCase,
  type RunStatus,
} from "../../../packages/test-engine/src/shared/ingest-schema.ts";
import { SEAWEEDFS_ENDPOINT } from "../seaweedfs.ts";
import { CI_HANDOFF_REGION } from "./ci-handoff.ts";
import { collectTestCases } from "./timings/test-cases.ts";

export const TEST_ENGINE_S3_BUCKET = "test-engine";
const COVERAGE_ROOT = path.join(".ci-reports", "coverage", "raw");
const JUNIT_ROOT = path.join(".ci-reports", "junit");
const INGEST_TIMEOUT_MS = 10_000;
const S3_PUT_TIMEOUT_MS = 10_000;
const MAX_COVERAGE_BYTES = 50 * 1024 * 1024;

export type TestEngineFetch = (
  input: Request | string,
  init?: RequestInit,
) => Promise<Response>;

export type TestEngineS3Config = {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
};

export type TestEngineUploadIdentity = {
  readonly workflow: string;
  readonly pipeline?: string | undefined;
  readonly commit?: string | undefined;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly exitCode: number;
};

export type TestEngineUploadOptions = {
  readonly root: string;
  readonly identity: TestEngineUploadIdentity;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: TestEngineFetch | undefined;
};

export type TestEngineUploadResult = {
  readonly skipped: boolean;
  readonly s3Uploaded: boolean;
  readonly ingestPosted: boolean;
  readonly s3Prefix: string | null;
  readonly testCaseCount: number;
  readonly coverageWorkspaceCount: number;
};

type CollectedCoverageFile = {
  readonly relativePath: string;
  readonly workspace: string;
  readonly format: CoverageFormat;
};

type MutableCoverageEntry = {
  workspace: string;
  format: CoverageFormat;
  linesTotal: number;
  linesCovered: number;
  functionsTotal: number;
  functionsCovered: number;
  branchesTotal: number;
  branchesCovered: number;
  s3Key?: string;
};

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeWorkspaceKey(value: string): string {
  return value.replaceAll("@", "").replaceAll("/", "__");
}

function coverageFormatForFilename(name: string): CoverageFormat | undefined {
  if (name === "lcov.info") return "lcov";
  if (name === "coverage.out") return "go";
  return name === "coverage.cobertura.xml" ? "cobertura" : undefined;
}

async function listCoverageFiles(coverageRoot: string): Promise<string[]> {
  const files: string[] = [];
  try {
    for await (const entry of new Bun.Glob("**/*").scan({
      cwd: coverageRoot,
      onlyFiles: true,
    })) {
      if (coverageFormatForFilename(path.basename(entry)) !== undefined) {
        files.push(entry);
      }
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  return files.sort();
}

function mergeCoverageEntry(
  aggregated: Map<string, MutableCoverageEntry>,
  entry: MutableCoverageEntry,
): void {
  const key = `${entry.workspace}\0${entry.format}`;
  const existing = aggregated.get(key);
  if (existing === undefined) {
    aggregated.set(key, entry);
    return;
  }
  existing.linesTotal += entry.linesTotal;
  existing.linesCovered += entry.linesCovered;
  existing.functionsTotal += entry.functionsTotal;
  existing.functionsCovered += entry.functionsCovered;
  existing.branchesTotal += entry.branchesTotal;
  existing.branchesCovered += entry.branchesCovered;
}

async function readCoverageFile(fullPath: string): Promise<string | undefined> {
  const file = Bun.file(fullPath);
  if (file.size === 0 || file.size > MAX_COVERAGE_BYTES) return undefined;
  try {
    return await file.text();
  } catch {
    return undefined;
  }
}

export async function collectCoverage(
  root: string,
  knownWorkspaces: ReadonlyMap<string, string>,
  s3Prefix: string | null,
): Promise<{
  readonly coverage: IngestCoverage[];
  readonly files: CollectedCoverageFile[];
}> {
  const coverageRoot = path.join(root, COVERAGE_ROOT);
  const relativePaths = await listCoverageFiles(coverageRoot);
  const files: CollectedCoverageFile[] = [];
  const aggregated = new Map<string, MutableCoverageEntry>();

  for (const relativePath of relativePaths) {
    const format = coverageFormatForFilename(path.basename(relativePath));
    if (format === undefined) continue;
    const content = await readCoverageFile(
      path.join(coverageRoot, relativePath),
    );
    if (content === undefined) continue;

    const sanitizedDir = relativePath.split(/[\\/]/u)[0] ?? "unknown";
    const workspace = knownWorkspaces.get(sanitizedDir) ?? sanitizedDir;
    const s3Key =
      s3Prefix === null ? undefined : `${s3Prefix}/coverage/${relativePath}.gz`;

    files.push({ relativePath, workspace, format });
    mergeCoverageEntry(aggregated, {
      workspace,
      format,
      ...parseCoverage(format, content),
      ...(s3Key === undefined ? {} : { s3Key }),
    });
  }

  return { coverage: [...aggregated.values()], files };
}

export function deriveRunStatus(
  exitCode: number,
  testCases: readonly IngestTestCase[],
): RunStatus {
  if (
    exitCode !== 0 ||
    testCases.some((testCase) => testCase.status === "failed")
  ) {
    return "failed";
  }
  return testCases.some((testCase) => testCase.status === "flaky")
    ? "flaky"
    : "passed";
}

function parsePositiveInt(raw: string | undefined): number | null {
  const trimmed = nonEmpty(raw);
  if (trimmed === undefined || !/^\d+$/u.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function resolveS3Config(
  env: Readonly<Record<string, string | undefined>>,
): TestEngineS3Config | undefined {
  const hasIngestUrl = nonEmpty(env["TEST_ENGINE_INGEST_URL"]) !== undefined;
  const accessKeyId =
    nonEmpty(env["TEST_ENGINE_S3_ACCESS_KEY_ID"]) ??
    (hasIngestUrl
      ? nonEmpty(env["SEAWEEDFS_HANDOFF_ACCESS_KEY_ID"])
      : undefined);
  const secretAccessKey =
    nonEmpty(env["TEST_ENGINE_S3_SECRET_ACCESS_KEY"]) ??
    (hasIngestUrl
      ? nonEmpty(env["SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY"])
      : undefined);

  if (accessKeyId === undefined || secretAccessKey === undefined) {
    return undefined;
  }

  return {
    accessKeyId,
    secretAccessKey,
    endpoint: nonEmpty(env["TEST_ENGINE_S3_ENDPOINT"]) ?? SEAWEEDFS_ENDPOINT,
    bucket: nonEmpty(env["TEST_ENGINE_S3_BUCKET"]) ?? TEST_ENGINE_S3_BUCKET,
    region: nonEmpty(env["TEST_ENGINE_S3_REGION"]) ?? CI_HANDOFF_REGION,
  };
}

export function buildIngestRunPayload(input: {
  readonly identity: TestEngineUploadIdentity;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly testCases: readonly IngestTestCase[];
  readonly coverage: readonly IngestCoverage[];
  readonly s3Prefix: string | null;
}): IngestRunPayload | undefined {
  const pipelineNumber = parsePositiveInt(
    input.identity.pipeline ?? input.env["CI_PIPELINE_NUMBER"],
  );
  const commitSha = nonEmpty(
    input.identity.commit ?? input.env["CI_COMMIT_SHA"],
  );
  if (pipelineNumber === null || commitSha === undefined) {
    return undefined;
  }

  return IngestRunPayloadSchema.parse({
    pipelineNumber,
    workflow: input.identity.workflow,
    commitSha,
    branch: nonEmpty(input.env["CI_COMMIT_BRANCH"]) ?? "unknown",
    event: nonEmpty(input.env["CI_PIPELINE_EVENT"]) ?? "unknown",
    prNumber: parsePositiveInt(input.env["CI_COMMIT_PULL_REQUEST"]),
    status: deriveRunStatus(input.identity.exitCode, input.testCases),
    durationMs: Math.max(
      0,
      Math.round(input.identity.finishedAt - input.identity.startedAt),
    ),
    startedAt: new Date(input.identity.startedAt).toISOString(),
    s3Prefix: input.s3Prefix,
    testCases: [...input.testCases],
    ...(input.coverage.length > 0 ? { coverage: [...input.coverage] } : {}),
  });
}

async function putS3Object(input: {
  readonly config: TestEngineS3Config;
  readonly key: string;
  readonly body: string | Uint8Array;
  readonly contentType: string;
  readonly fetchImpl: TestEngineFetch;
}): Promise<void> {
  const request = createSignedS3Request(
    {
      accessKeyId: input.config.accessKeyId,
      secretAccessKey: input.config.secretAccessKey,
      endpoint: input.config.endpoint,
      bucket: input.config.bucket,
      region: input.config.region,
      forcePathStyle: true,
    },
    {
      method: "PUT",
      key: input.key,
      body: input.body,
      contentType: input.contentType,
      signal: AbortSignal.timeout(S3_PUT_TIMEOUT_MS),
    },
  );
  const response = await input.fetchImpl(request);
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(
      `S3 PUT ${input.key} failed (${response.status.toString()})`,
    );
  }
}

async function uploadArtifactsToS3(input: {
  readonly config: TestEngineS3Config;
  readonly root: string;
  readonly s3Prefix: string;
  readonly payload: IngestRunPayload;
  readonly junitReportPaths: readonly string[];
  readonly coverageFiles: readonly CollectedCoverageFile[];
  readonly fetchImpl: TestEngineFetch;
}): Promise<boolean> {
  const { config, fetchImpl, s3Prefix, payload } = input;
  const put = (key: string, body: string | Uint8Array, contentType: string) =>
    putS3Object({ config, key, body, contentType, fetchImpl });
  const putGzipFile = async (sourcePath: string, key: string) => {
    const raw = new Uint8Array(await Bun.file(sourcePath).arrayBuffer());
    await put(key, Bun.gzipSync(raw), "application/gzip");
  };
  try {
    const manifest = {
      pipelineNumber: payload.pipelineNumber,
      workflow: payload.workflow,
      commitSha: payload.commitSha,
      branch: payload.branch,
      event: payload.event,
      prNumber: payload.prNumber ?? null,
      status: payload.status,
      durationMs: payload.durationMs,
      startedAt: payload.startedAt,
      testCaseCount: payload.testCases.length,
      coverageWorkspaceCount: payload.coverage?.length ?? 0,
      junitFiles: input.junitReportPaths,
      coverageFiles: input.coverageFiles.map((file) => file.relativePath),
    };
    await put(
      `${s3Prefix}/manifest.json`,
      `${JSON.stringify(manifest)}\n`,
      "application/json",
    );
    await put(
      `${s3Prefix}/test-cases.json.gz`,
      Bun.gzipSync(new TextEncoder().encode(JSON.stringify(payload.testCases))),
      "application/gzip",
    );
    for (const reportPath of input.junitReportPaths) {
      await putGzipFile(
        path.join(input.root, JUNIT_ROOT, reportPath),
        `${s3Prefix}/junit/${reportPath}.gz`,
      );
    }
    for (const covFile of input.coverageFiles) {
      await putGzipFile(
        path.join(input.root, COVERAGE_ROOT, covFile.relativePath),
        `${s3Prefix}/coverage/${covFile.relativePath}.gz`,
      );
    }
    return true;
  } catch {
    console.error("Test Engine S3 upload failed; continuing");
    return false;
  }
}

async function postIngestPayload(
  ingestUrl: string,
  token: string | undefined,
  payload: IngestRunPayload,
  fetchImpl: TestEngineFetch,
): Promise<boolean> {
  try {
    const endpoint = `${ingestUrl.replace(/\/+$/u, "")}/api/ingest/run`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    };
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(INGEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok) {
      console.error(
        `Test Engine ingest returned HTTP ${response.status.toString()}; continuing`,
      );
      return false;
    }
    return true;
  } catch {
    console.error("Test Engine ingest POST failed; continuing");
    return false;
  }
}

type S3UploadResult = TestEngineUploadResult;
function skippedResult(
  testCaseCount = 0,
  coverageWorkspaceCount = 0,
): S3UploadResult {
  return {
    skipped: true,
    s3Uploaded: false,
    ingestPosted: false,
    s3Prefix: null,
    testCaseCount,
    coverageWorkspaceCount,
  };
}

function stripS3Keys(payload: IngestRunPayload): IngestRunPayload {
  return {
    ...payload,
    s3Prefix: null,
    ...(payload.coverage === undefined
      ? {}
      : {
          coverage: payload.coverage.map(({ s3Key: _s3Key, ...rest }) => rest),
        }),
  };
}

/**
 * Best-effort upload of JUnit test cases and optional coverage reports to S3
 * and the Test Engine ingest endpoint. Never throws and never fails a CI step.
 */
export async function uploadToTestEngine(
  options: TestEngineUploadOptions,
): Promise<TestEngineUploadResult> {
  const env = options.env ?? Bun.env;
  const fetchImpl: TestEngineFetch = options.fetchImpl ?? fetch;
  const ingestUrl = nonEmpty(env["TEST_ENGINE_INGEST_URL"]);
  const s3Config = resolveS3Config(env);
  if (s3Config === undefined && ingestUrl === undefined) return skippedResult();

  try {
    const { testCases, reportPaths } = await collectTestCases(options.root);
    const knownWorkspaces = new Map(
      testCases.map((tc) => [sanitizeWorkspaceKey(tc.workspace), tc.workspace]),
    );
    const pipelineNumber = parsePositiveInt(
      options.identity.pipeline ?? env["CI_PIPELINE_NUMBER"],
    );
    const candidatePrefix =
      pipelineNumber === null || s3Config === undefined
        ? null
        : `runs/${pipelineNumber.toString()}/${options.identity.workflow}`;
    const { coverage, files: coverageFiles } = await collectCoverage(
      options.root,
      knownWorkspaces,
      candidatePrefix,
    );
    const payload = buildIngestRunPayload({
      identity: options.identity,
      env,
      testCases,
      coverage,
      s3Prefix: candidatePrefix,
    });
    if (payload === undefined) {
      return skippedResult(testCases.length, coverage.length);
    }

    const s3Uploaded =
      s3Config === undefined || candidatePrefix === null
        ? false
        : await uploadArtifactsToS3({
            config: s3Config,
            root: options.root,
            s3Prefix: candidatePrefix,
            payload,
            junitReportPaths: reportPaths,
            coverageFiles,
            fetchImpl,
          });
    const effectivePayload =
      s3Uploaded || payload.s3Prefix === null ? payload : stripS3Keys(payload);
    const ingestPosted =
      ingestUrl === undefined
        ? false
        : await postIngestPayload(
            ingestUrl,
            nonEmpty(env["TEST_ENGINE_INGEST_TOKEN"]),
            effectivePayload,
            fetchImpl,
          );
    return {
      skipped: false,
      s3Uploaded,
      ingestPosted,
      s3Prefix: s3Uploaded ? candidatePrefix : null,
      testCaseCount: testCases.length,
      coverageWorkspaceCount: coverage.length,
    };
  } catch {
    console.error("Test Engine upload failed unexpectedly; continuing");
    return { ...skippedResult(), skipped: false };
  }
}
