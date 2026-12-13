import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";
import { loadSitesCatalog } from "./config.ts";
import {
  fetchPosthogCompletedExport,
  type FetchLike,
} from "./posthog-catchup-fetch.ts";
import {
  CompletedExportSchema,
  createPosthogExportSource,
} from "./posthog-catchup-export.ts";
import {
  catchupTimestampMicros,
  planPosthogCatchup,
  type CatchupRange,
} from "./posthog-catchup.ts";
import { createPostgresCatchupReader } from "./posthog-catchup-postgres.ts";
import {
  createControlledPosthogExport,
  waitForControlledPosthogExport,
} from "./posthog-catchup-controlled.ts";
import { verifyPosthogExportScope } from "./posthog-catchup-provenance.ts";

export type PreflightArgs = {
  readonly runId: string;
  readonly range: CatchupRange;
  readonly projectId: number;
};

export function parsePreflightArgs(args: readonly string[]): PreflightArgs {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    if (
      name === undefined ||
      value === undefined ||
      !["--run-id", "--start", "--end", "--project-id"].includes(name) ||
      value.startsWith("--") ||
      values.has(name)
    )
      throw new Error("invalid preflight arguments");
    values.set(name, value);
  }
  const runId = values.get("--run-id");
  const start = values.get("--start");
  const end = values.get("--end");
  const project = values.get("--project-id") ?? "549883";
  const projectId = Number(project);
  if (
    runId === undefined ||
    start === undefined ||
    end === undefined ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
      runId,
    ) ||
    !/^[1-9]\d*$/u.test(project) ||
    !Number.isSafeInteger(projectId)
  )
    throw new Error("run id, project id and UTC bounds are required");
  const startMicros = catchupTimestampMicros(start);
  const endMicros = catchupTimestampMicros(end);
  if (
    startMicros < 0n ||
    startMicros >= endMicros ||
    startMicros % 1_000_000n !== 0n ||
    endMicros % 1_000_000n !== 0n ||
    endMicros - startMicros > 7n * 24n * 60n * 60n * 1_000_000n
  )
    throw new Error("invalid export interval");
  return { runId, range: { start, end }, projectId };
}

/** Controlled creation has no caller-provided export run. */
export function parseControlledArgs(
  args: readonly string[],
): Omit<PreflightArgs, "runId"> {
  if (args.includes("--run-id"))
    throw new Error("run id is not allowed when creating an export");
  const { runId: _unused, ...options } = parsePreflightArgs([
    "--run-id",
    "00000000-0000-0000-0000-000000000000",
    ...args,
  ]);
  return options;
}

async function closePreflight(
  client: PoolClient,
  began: boolean,
  failed: boolean,
): Promise<void> {
  try {
    if (began) await client.query("ROLLBACK");
  } catch (error) {
    const originalFailed = failed;
    failed = true;
    if (!originalFailed) throw error;
  } finally {
    client.release(failed);
  }
}

/** Read-only preflight; metadata verifies request scope, not late-arrival completeness. */
export async function runPosthogCatchupPreflight(
  options: PreflightArgs & {
    readonly apiKey: string;
    readonly pool: Pool;
    readonly fetchFn?: FetchLike;
    readonly catalog?: ResolvedSitesCatalog;
  },
): Promise<{
  readonly executionId: string;
  readonly startedAt: string;
  readonly runId: string;
  readonly projectId: number;
  readonly range: CatchupRange;
  readonly snapshotId: string;
  readonly exportRecords: number;
  readonly exact: number;
  readonly missing: number;
  readonly conflict: number;
  readonly ambiguous: number;
  readonly scopeVerified: true;
  readonly sourceCompletenessVerified: false;
}> {
  const executionId = randomUUID();
  const startedAt = new Date().toISOString();
  const downloaded = await fetchPosthogCompletedExport({
    ...options,
    apiKey: options.apiKey,
  });
  const exportStatus = CompletedExportSchema.parse(downloaded.receipt.status);
  await verifyPosthogExportScope({
    runId: options.runId,
    projectId: options.projectId,
    apiKey: options.apiKey,
    range: options.range,
    recordsCompleted: exportStatus.records_completed,
    fetchFn: options.fetchFn,
  });
  const catalog =
    options.catalog ??
    (await loadSitesCatalog(Bun.env["ANALYTICS_SITES_CONFIG_PATH"]));
  const source = createPosthogExportSource({ ...downloaded, catalog });
  const client = await options.pool.connect();
  let began = false;
  let failed = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    began = true;
    const plan = await planPosthogCatchup({
      range: options.range,
      source,
      target: createPostgresCatchupReader(client),
    });
    const count = (status: "exact" | "missing" | "conflict" | "ambiguous") =>
      plan.decisions.filter((item) => item.status === status).length;
    return {
      executionId,
      startedAt,
      runId: options.runId,
      projectId: options.projectId,
      range: options.range,
      snapshotId: plan.snapshotId,
      exportRecords: plan.decisions.length,
      exact: count("exact"),
      missing: count("missing"),
      conflict: count("conflict"),
      ambiguous: count("ambiguous"),
      scopeVerified: true,
      sourceCompletenessVerified: false,
    };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await closePreflight(client, began, failed);
  }
}

/** Create, await and compare in one process so the request is known to the caller. */
export async function runControlledPosthogCatchup(
  options: Omit<PreflightArgs, "runId"> & {
    readonly apiKey: string;
    readonly pool: Pool;
    readonly signal: AbortSignal;
    readonly onCreated: (runId: string) => void;
    readonly fetchFn?: FetchLike;
    readonly catalog?: ResolvedSitesCatalog;
    readonly delay?: (signal: AbortSignal) => Promise<void>;
  },
) {
  const runId = await createControlledPosthogExport(options);
  options.onCreated(runId);
  await waitForControlledPosthogExport({ ...options, runId });
  const summary = await runPosthogCatchupPreflight({ ...options, runId });
  return { ...summary, requestControlled: true as const };
}

if (import.meta.main) {
  if (Bun.argv.length === 3 && Bun.argv[2] === "--help") {
    process.stdout.write(
      "Usage: bun run --cwd packages/analytics catchup:posthog [--create | --run-id UUID] --start UTC --end UTC [--project-id ID]\n",
    );
    process.exit(0);
  }
  const apiKey = Bun.env["POSTHOG_CLI_API_KEY"]?.trim();
  const databaseUrl = Bun.env["DATABASE_URL"]?.trim();
  if (
    apiKey === undefined ||
    apiKey === "" ||
    databaseUrl === undefined ||
    databaseUrl === ""
  )
    throw new Error("POSTHOG_CLI_API_KEY and DATABASE_URL are required");
  const creating = Bun.argv[2] === "--create";
  const args = creating
    ? parseControlledArgs(Bun.argv.slice(3))
    : parsePreflightArgs(Bun.argv.slice(2));
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  try {
    let summary: Awaited<ReturnType<typeof runPosthogCatchupPreflight>>;
    if (creating) {
      // A lost or interrupted POST may still have created an export. Print the
      // returned identifier before waiting so an operator can inspect it.
      const signal = AbortSignal.timeout(15 * 60 * 1000);
      summary = await runControlledPosthogCatchup({
        ...args,
        apiKey,
        pool,
        signal,
        onCreated: (runId) => {
          process.stdout.write(
            `${JSON.stringify({ status: "created", runId })}\n`,
          );
        },
      });
    } else if ("runId" in args && typeof args.runId === "string") {
      summary = await runPosthogCatchupPreflight({
        ...args,
        runId: args.runId,
        apiKey,
        pool,
      });
    } else {
      throw new Error("missing export run id");
    }
    process.stdout.write(
      `${JSON.stringify({ ...summary, mode: "read-only", requestControlled: creating, note: "Run and source metadata verify export scope; late-arrival completeness remains unverified." })}\n`,
    );
  } finally {
    await pool.end();
  }
}
