import type { Client } from "@temporalio/client";
import { z } from "zod/v4";
import { GlitterContextAuditResultSchema } from "#activities/glitter/context/audit/glitter-context-audit-schema.ts";
import { GlitterCorpusSnapshotPinSchema } from "#activities/glitter/context/refresh/glitter-context-refresh-corpus.ts";
import { withTemporalClient } from "#scripts/temporal-client.ts";
import {
  parseOperatorFlags,
  startOperatorWorkflow,
} from "#scripts/glitter/operator-workflow-client.ts";

function usage(): never {
  console.error(
    [
      "Usage:",
      "  TEMPORAL_NAMESPACE=prod bun run glitter:operate context-refresh --dry-run=<true|false> --max-estimated-cost-usd=<usd> [--now=<iso>] [--snapshot-id=<uuid> --snapshot-sha256=<sha256>] [--wait=true]",
      "  TEMPORAL_NAMESPACE=prod bun run glitter:operate context-audit [--now=<iso>] [--snapshot-id=<uuid> --snapshot-sha256=<sha256>] [--wait=true]",
    ].join("\n"),
  );
  process.exit(2);
}

function flags(argv: readonly string[]): Record<string, string> {
  return parseOperatorFlags(argv, usage);
}

/**
 * Flags shared by both Glitter context commands: an optional evaluation clock
 * and an optional corpus-snapshot pin, plus whether to await the result. Kept
 * as one fragment so the two command schemas cannot drift apart.
 */
/**
 * `--now=<iso>` is typed by an operator, and ISO 8601 accepts minute precision
 * ("2026-09-20T12:00Z"). zod 4.6 made `z.iso.datetime()` require seconds, so
 * fill in the missing seconds rather than rejecting a form the flag has always
 * documented. Input that is not minute-precision is left alone and still has
 * to pass the strict validator.
 */
const OperatorInstantSchema = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const withSeconds = value.replace(
      /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})$/u,
      "$1:00$2",
    );
    return withSeconds;
  },
  z.iso.datetime({ offset: true }),
);

const CONTEXT_COMMAND_FLAGS = {
  now: OperatorInstantSchema.optional(),
  "snapshot-id": z.uuid().optional(),
  "snapshot-sha256": z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  wait: z.enum(["true", "false"]).default("false"),
} as const;

type ContextCommandFlags = {
  now?: string | undefined;
  "snapshot-id"?: string | undefined;
  "snapshot-sha256"?: string | undefined;
};

/**
 * Starts one of the two Glitter context workflows. They differ only in
 * workflow type, workflow-id prefix, and any command-specific arguments; the
 * clock and snapshot pin are carried identically by both.
 */
async function startContextWorkflow(input: {
  client: Client;
  workflowType: string;
  workflowIdPrefix: string;
  parsed: ContextCommandFlags;
  extraArgs?: Record<string, unknown>;
}) {
  const { parsed } = input;
  const snapshot =
    parsed["snapshot-id"] === undefined &&
    parsed["snapshot-sha256"] === undefined
      ? undefined
      : GlitterCorpusSnapshotPinSchema.parse({
          snapshotId: parsed["snapshot-id"],
          snapshotSha256: parsed["snapshot-sha256"],
        });
  return await startOperatorWorkflow({
    client: input.client,
    workflowType: input.workflowType,
    workflowId: `${input.workflowIdPrefix}-${crypto.randomUUID()}`,
    args: [
      {
        ...input.extraArgs,
        ...(parsed.now === undefined ? {} : { now: parsed.now }),
        ...(snapshot === undefined ? {} : { snapshot }),
      },
    ],
  });
}

async function runContextRefresh(
  client: Client,
  argv: readonly string[],
): Promise<void> {
  const parsed = z
    .object({
      "dry-run": z.enum(["true", "false"]),
      "max-estimated-cost-usd": z.coerce.number().positive(),
      ...CONTEXT_COMMAND_FLAGS,
    })
    .strict()
    .parse(flags(argv));
  const handle = await startContextWorkflow({
    client,
    workflowType: "runGlitterContextRefresh",
    workflowIdPrefix: "glitter-context-refresh-manual",
    parsed,
    extraArgs: {
      dryRun: parsed["dry-run"] === "true",
      maxEstimatedCostUsd: parsed["max-estimated-cost-usd"],
    },
  });
  if (parsed.wait === "true") {
    const result = z
      .object({
        outcome: z.enum(["s3-published", "no-diff", "dry-run"]),
        snapshotId: z.uuid(),
        snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
        proposalSha256: z.string().regex(/^[0-9a-f]{64}$/),
        eligiblePeople: z.array(z.string()),
        refreshedPeople: z.array(z.string()),
        // People this run could not refresh, with the reason. The schema is
        // strict, so this has to track the activity's result type or a waiting
        // operator's `.parse()` throws after a billable run has already
        // succeeded — hiding the result and inviting a needless rerun.
        skippedPeople: z.array(
          z.object({ personId: z.string(), reason: z.string() }).strict(),
        ),
        relationshipProposalCount: z.number().int().nonnegative(),
        generation: z
          .object({
            maxUncachedCostUsd: z.number().nonnegative(),
            preflightEstimatedCostUsd: z.number().nonnegative(),
            actualUncachedCostUsd: z.number().nonnegative(),
            cacheHits: z.number().int().nonnegative(),
            cacheMisses: z.number().int().nonnegative(),
            inputTokens: z.number().int().nonnegative(),
            outputTokens: z.number().int().nonnegative(),
            cachedInputTokens: z.number().int().nonnegative(),
            artifactKeys: z.array(z.string()),
          })
          .strict(),
        changedFiles: z.array(z.string()),
        snapshotPrefix: z.string().optional(),
        manifestSha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      })
      .strict()
      .parse(await handle.result());
    console.warn(JSON.stringify(result, null, 2));
  }
}

async function runContextAudit(
  client: Client,
  argv: readonly string[],
): Promise<void> {
  const parsed = z.object(CONTEXT_COMMAND_FLAGS).strict().parse(flags(argv));
  const handle = await startContextWorkflow({
    client,
    workflowType: "runGlitterContextAudit",
    workflowIdPrefix: "glitter-context-audit",
    parsed,
  });
  if (parsed.wait === "true") {
    console.warn(
      JSON.stringify(
        GlitterContextAuditResultSchema.parse(await handle.result()),
        null,
        2,
      ),
    );
  }
}

async function main(): Promise<void> {
  const [command, ...argv] = process.argv.slice(2);
  if (command === undefined) {
    usage();
  }
  await withTemporalClient({}, async (client) => {
    switch (command) {
      case "context-refresh": {
        await runContextRefresh(client, argv);

        break;
      }
      case "context-audit": {
        await runContextAudit(client, argv);

        break;
      }
      default: {
        usage();
      }
    }
  });
}

await main();
