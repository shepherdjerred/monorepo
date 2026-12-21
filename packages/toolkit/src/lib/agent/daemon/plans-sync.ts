import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  AgentKeySchema,
  MAX_PLAN_CONTENT_BYTES,
} from "@shepherdjerred/agent-identity/schema";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  readRegisteredPlans,
  type RegisteredPlanRecord,
  type UploadedPlanRecord,
} from "#lib/agent/state.ts";

const MAX_PLAN_TITLE_LEN = 500;

export type SyncLocalPlansInput = {
  readonly plansFile: string;
  readonly machineId: string;
  readonly previousUploaded: readonly UploadedPlanRecord[];
  readonly upsertPlan: AgentsClient["upsertPlan"];
  readonly observedAt: string;
};

export type SyncLocalPlansResult = {
  readonly uploadedCount: number;
  readonly skippedCount: number;
  readonly uploadedPlans: readonly UploadedPlanRecord[];
  readonly warnings: readonly string[];
};

function tupleKey(agentKey: string, sourcePath: string): string {
  return `${agentKey}\0${sourcePath}`;
}

function headingFromMarkdown(content: string): string | undefined {
  for (const line of content.split(/\r?\n/u)) {
    const match = /^#{1,6}[ \t]+(\S.*)$/u.exec(line.trim());
    if (match?.[1] !== undefined) {
      const cleaned = match[1].replace(/[ \t]*#+$/u, "").trim();
      if (cleaned.length > 0) return cleaned;
    }
  }
  return undefined;
}

function derivePlanTitle(
  record: RegisteredPlanRecord,
  sourcePath: string,
  content: string,
): string {
  const explicit = record.title?.trim();
  const heading = headingFromMarkdown(content);
  const stem = path.basename(sourcePath, path.extname(sourcePath)).trim();
  const fallback = path.basename(sourcePath).trim() || "Plan";
  const chosen =
    (explicit !== undefined && explicit.length > 0 ? explicit : undefined) ??
    heading ??
    (stem.length > 0 ? stem : fallback);
  return chosen.slice(0, MAX_PLAN_TITLE_LEN);
}

async function readPlanContentIfEligible(
  sourcePath: string,
  warnings: string[],
): Promise<{ readonly content: string; readonly bytes: number } | null> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(sourcePath);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  if (info.size > MAX_PLAN_CONTENT_BYTES) {
    warnings.push(
      `Skipping oversized plan ${sourcePath} (${String(info.size)} bytes > ${String(MAX_PLAN_CONTENT_BYTES)})`,
    );
    return null;
  }
  let content: string;
  try {
    content = await readFile(sourcePath, "utf8");
  } catch {
    return null;
  }
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_PLAN_CONTENT_BYTES) {
    warnings.push(
      `Skipping oversized plan ${sourcePath} (${String(bytes)} bytes > ${String(MAX_PLAN_CONTENT_BYTES)})`,
    );
    return null;
  }
  return { content, bytes };
}

/**
 * Uploads any new or modified local markdown plans listed in
 * `~/.local/state/agent-reporter/plans.json` to `packages/agents` (`plans.upsert`),
 * deduplicating by `(agentKey, sourcePath, sha256)` via `daemon-state.json`.
 */
export async function syncLocalPlans(
  input: SyncLocalPlansInput,
): Promise<SyncLocalPlansResult> {
  const registered = await readRegisteredPlans(input.plansFile);
  const uploadedByTuple = new Map<string, UploadedPlanRecord>(
    input.previousUploaded.map((item) => [
      tupleKey(item.agentKey, item.sourcePath),
      item,
    ]),
  );
  const warnings: string[] = [];
  let uploadedCount = 0;
  let skippedCount = 0;

  for (const plan of registered) {
    if (!AgentKeySchema.safeParse(plan.agentKey).success) {
      warnings.push(`Skipping plan with invalid agentKey "${plan.agentKey}"`);
      continue;
    }
    const sourcePath = path.resolve(plan.path);
    const loaded = await readPlanContentIfEligible(sourcePath, warnings);
    if (loaded === null) continue;

    const sha256 = createHash("sha256")
      .update(loaded.content, "utf8")
      .digest("hex");
    const key = tupleKey(plan.agentKey, sourcePath);
    if (uploadedByTuple.get(key)?.sha256 === sha256) {
      skippedCount += 1;
      continue;
    }

    const title = derivePlanTitle(plan, sourcePath, loaded.content);
    try {
      await input.upsertPlan({
        agentKey: plan.agentKey,
        title,
        sourcePath,
        machineId: input.machineId,
        content: loaded.content,
        sha256,
        bytes: loaded.bytes,
      });
      uploadedByTuple.set(key, {
        agentKey: plan.agentKey,
        sourcePath,
        sha256,
        uploadedAt: input.observedAt,
      });
      uploadedCount += 1;
    } catch (error: unknown) {
      warnings.push(
        `Failed to upload plan ${sourcePath} for ${plan.agentKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    uploadedCount,
    skippedCount,
    uploadedPlans: [...uploadedByTuple.values()],
    warnings,
  };
}

export async function syncLocalPlansIfSupported(params: {
  readonly upsertPlan?: AgentsClient["upsertPlan"] | undefined;
  readonly plansFile: string;
  readonly machineId: string;
  readonly previousUploaded: readonly UploadedPlanRecord[] | undefined;
  readonly observedAt: string;
  readonly warnings: string[];
}): Promise<{
  readonly plansUploaded: number;
  readonly uploadedPlans: readonly UploadedPlanRecord[];
}> {
  const previous = params.previousUploaded ?? [];
  if (params.upsertPlan === undefined) {
    return { plansUploaded: 0, uploadedPlans: previous };
  }
  const result = await syncLocalPlans({
    plansFile: params.plansFile,
    machineId: params.machineId,
    previousUploaded: previous,
    upsertPlan: params.upsertPlan,
    observedAt: params.observedAt,
  });
  params.warnings.push(...result.warnings);
  return {
    plansUploaded: result.uploadedCount,
    uploadedPlans: result.uploadedPlans,
  };
}
