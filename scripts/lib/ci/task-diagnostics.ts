import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { TestTimingsSchema } from "./timings/test-timings.ts";
import { WorkspaceUsageSchema } from "./workspace-usage.ts";

const Timestamp = z.number().int().nonnegative();
const Name = z
  .string()
  .regex(/^[\w@./:#-]+$/u)
  .max(300);
const Hash = z
  .string()
  .regex(/^[a-f\d]+$/u)
  .max(128);
// Turbo repeats paths across tasks. Scan for ASCII controls without
// allocating an array of all characters for each occurrence.
const InputPath = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    for (let i = 0; i < value.length; i++) {
      const code = value.codePointAt(i) ?? 0;
      if (code === 127 || code < 32) return false;
    }
    return !path.isAbsolute(value);
  });
const InputHashes = z.record(InputPath, Hash);
const VariableName = z.string().regex(/^[A-Z_][A-Z\d_]*$/u);
const RawHashes = z.record(z.string(), z.unknown());
const RawSummary = z
  .object({
    globalCacheInputs: z.object({ files: RawHashes.optional() }).optional(),
    tasks: z.array(
      z
        .object({
          inputs: RawHashes.optional(),
          resolvedTaskDefinition: z
            .object({
              env: z.array(z.unknown()).nullish(),
              passThroughEnv: z.array(z.unknown()).nullish(),
            })
            .optional(),
        })
        .loose(),
    ),
  })
  .loose();
const Execution = z.object({
  startTime: Timestamp,
  endTime: Timestamp.optional(),
  exitCode: z.number().int().nullable().optional(),
});

// Zod strips every unlisted field at every level. In particular, summaries
// contain environment values, commands and logs which must never be retained.
export const TurboDiagnosticSchema = z.object({
  globalInputHashes: InputHashes.optional(),
  id: Name,
  turboVersion: z.string().regex(/^[\w.+-]+$/u),
  execution: Execution.extend({
    success: Timestamp,
    failed: Timestamp,
    cached: Timestamp,
    attempted: Timestamp,
  }),
  tasks: z
    .array(
      z.object({
        taskId: Name,
        hash: Hash,
        hashOfExternalDependencies: Hash.optional(),
        inputHashes: InputHashes.optional(),
        environmentVariableNames: z
          .array(z.string().regex(/^[A-Z_][A-Z\d_]*$/u))
          .optional(),
        cache: z.object({
          local: z.boolean(),
          remote: z.boolean(),
          status: z.enum(["HIT", "MISS", "BYPASS"]),
          timeSaved: z.number().nonnegative(),
        }),
        dependencies: z.array(Name),
        execution: Execution.optional(),
      }),
    )
    .max(10_000),
});

const BrowserSelectionSchema = z.object({
  base: z
    .string()
    .regex(/^[a-f\d]{40}$/u)
    .nullable(),
  mode: z.enum(["all", "selected"]),
  partition: z.enum(["all", "primary", "apps", "media"]).optional(),
  targets: z.array(z.object({ package: Name, cache: Name })),
});

const ResourceBytes = z.number().int().nonnegative();
export const BenchmarkResourcesSchema = z.object({
  version: z.literal(1),
  variant: z.enum(["baseline", "candidate"]),
  intervalMs: z.literal(10_000),
  collectionFailed: z.boolean(),
  samples: z
    .array(
      z.object({
        at: Timestamp,
        memory: z.object({
          currentBytes: ResourceBytes,
          peakBytes: ResourceBytes,
          limitBytes: ResourceBytes,
          limitHits: ResourceBytes,
          oomEvents: ResourceBytes,
          oomKills: ResourceBytes,
        }),
        filesystems: z
          .array(
            z.object({
              path: z.enum(["/woodpecker/tmp", "/woodpecker/gradle"]),
              filesystem: z.enum(["tmpfs", "shared"]),
              capacityBytes: ResourceBytes,
              usedBytes: ResourceBytes,
              availableBytes: ResourceBytes,
            }),
          )
          .length(2),
      }),
    )
    .min(1)
    .max(721),
});
export type BenchmarkResources = z.infer<typeof BenchmarkResourcesSchema>;

export const TaskDiagnosticsSchema = z.object({
  version: z.literal(1),
  pipeline: z.string().regex(/^\d+$/u),
  commit: z.string().regex(/^[a-f\d]{40}$/u),
  workflow: z.enum([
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
  ]),
  startedAt: Timestamp,
  finishedAt: Timestamp,
  exitCode: z.number().int(),
  collectionFailed: z.boolean(),
  benchmarkResources: BenchmarkResourcesSchema.optional(),
  workspaceUsage: WorkspaceUsageSchema.optional(),
  /** Per-suite JUnit wall time; absent when its best-effort collection failed. */
  testTimings: TestTimingsSchema.optional(),
  /** Best-effort `sccache --show-stats --stats-format=json` snapshot when `RUSTC_WRAPPER` is `sccache`. */
  sccache: z.unknown().optional(),
  turbo: z.array(TurboDiagnosticSchema),
  browserSelection: BrowserSelectionSchema.optional(),
});

export type TaskDiagnostics = z.infer<typeof TaskDiagnosticsSchema>;

/** Sanitize `sccache --show-stats --stats-format=json`, redacting any URL userinfo. */
export function sanitizeSccacheStats(raw: unknown): Record<string, unknown> {
  const parsed = z.record(z.string(), z.unknown()).parse(raw);
  const out: Record<string, unknown> = { ...parsed };
  if (typeof out["cache_location"] === "string") {
    out["cache_location"] = out["cache_location"].replaceAll(
      /(https?:\/\/)[^/\s@]+@/giu,
      "$1",
    );
  }
  return out;
}

// The two file-backed fields are validated on read. Re-parsing the entire
// envelope would copy and validate hundreds of thousands of hashes again.
const ReportMetadata = TaskDiagnosticsSchema.omit({
  turbo: true,
  browserSelection: true,
});

/** Filter private paths before validating every retained path and hash. */
export function sanitizeTurboInputs(raw: unknown) {
  const summary = RawSummary.parse(raw);
  return TurboDiagnosticSchema.parse({
    ...summary,
    ...(summary.globalCacheInputs?.files === undefined
      ? {}
      : { globalInputHashes: sanitizeHashes(summary.globalCacheInputs.files) }),
    tasks: summary.tasks.map((task) => ({
      ...task,
      ...(task.inputs === undefined
        ? {}
        : { inputHashes: sanitizeHashes(task.inputs) }),
      ...(task.resolvedTaskDefinition === undefined
        ? {}
        : {
            environmentVariableNames: variableNames(
              task.resolvedTaskDefinition,
            ),
          }),
    })),
  });
}

function sanitizeHashes(inputs: Record<string, unknown>) {
  const hashes: Record<string, unknown> = {};
  for (const name of Object.keys(inputs)) {
    if (
      /(?:^|\/)\.env(?:\.|$)|(?:^|\/)(?:credentials|secrets)(?:\.|\/|$)/iu.test(
        name,
      )
    )
      continue;
    hashes[name] = inputs[name];
  }
  return hashes;
}
function variableNames(definition: {
  env?: unknown[] | null | undefined;
  passThroughEnv?: unknown[] | null | undefined;
}) {
  return [
    ...new Set(
      [...(definition.env ?? []), ...(definition.passThroughEnv ?? [])].flatMap(
        (value) => {
          const parsed = VariableName.safeParse(value);
          return parsed.success ? [parsed.data] : [];
        },
      ),
    ),
  ].sort();
}

export async function summaryFiles(root: string): Promise<string[]> {
  try {
    const files = await readdir(path.join(root, ".turbo/runs"));
    return files.filter((name) => name.endsWith(".json"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return [];
    throw error;
  }
}

async function readBoundedJson(
  filename: string,
  maxBytes = 20 * 1024 * 1024,
): Promise<unknown> {
  const file = Bun.file(filename);
  if (file.size > maxBytes)
    throw new Error("Diagnostic input exceeds its size limit");
  return file.json();
}

/**
 * Upper bound for a single `.turbo/runs/*.json` summary before allowlist
 * stripping. The measured full 128-package / 563-task graph reached ~189 MiB
 * because Turbo repeats every task's input file hashes.
 */
export const TURBO_SUMMARY_MAX_BYTES = 512 * 1024 * 1024;

export async function collectTaskDiagnostics(
  identity: Omit<
    TaskDiagnostics,
    "turbo" | "browserSelection" | "collectionFailed"
  >,
  previousSummaries: ReadonlySet<string>,
  root: string,
): Promise<TaskDiagnostics> {
  const files = await summaryFiles(root);
  const turbo = await Promise.all(
    files
      .filter((name) => !previousSummaries.has(name))
      .sort()
      .map(async (name) =>
        sanitizeTurboInputs(
          await readBoundedJson(
            path.join(root, ".turbo/runs", name),
            TURBO_SUMMARY_MAX_BYTES,
          ),
        ),
      ),
  );
  const selectionPath = path.join(root, "playwright-selection-report.json");
  const selectionFile = Bun.file(selectionPath);
  const isBrowserWorkflow =
    identity.workflow === "playwright-e2e" ||
    identity.workflow === "playwright-apps-e2e" ||
    identity.workflow === "playwright-media-e2e";
  const browserSelection =
    isBrowserWorkflow && (await selectionFile.exists())
      ? BrowserSelectionSchema.parse(await readBoundedJson(selectionPath))
      : undefined;
  return {
    ...ReportMetadata.parse({ ...identity, collectionFailed: false }),
    turbo,
    browserSelection,
  };
}
