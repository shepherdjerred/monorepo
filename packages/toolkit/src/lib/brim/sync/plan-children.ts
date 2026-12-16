import path from "node:path";
import type { RegisterAgentExpandedInput } from "@shepherdjerred/agent-identity/registry-contract";
import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import type { AgentsClient } from "#lib/agent/client.ts";
import { defaultHistoryPaths } from "#lib/history/paths.ts";
import {
  type AntigravitySummary,
  readAntigravitySummaries,
} from "#lib/history/sources/antigravity/antigravity-transcript.ts";

type PlanSyncError = {
  readonly sourcePath: string;
  readonly message: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function childRegistration(
  id: string,
  summary: AntigravitySummary,
  nowIso: string,
): RegisterAgentExpandedInput | undefined {
  const parentId = summary.parentConversationId;
  if (parentId === undefined || parentId === id) return undefined;
  const childKey = `antigravity:${id}`;
  const parentKey = `antigravity:${parentId}`;
  if (
    !AgentKeySchema.safeParse(childKey).success ||
    !AgentKeySchema.safeParse(parentKey).success
  ) {
    return undefined;
  }
  const title = (summary.title ?? "antigravity").slice(0, 200);
  return {
    agent: {
      key: childKey,
      kind: "agent",
      name: title.length > 0 ? title : "antigravity",
      metadata: {
        harness: "antigravity",
        sessionId: id,
        parentKey,
      },
    },
    // Summary rows are historical. createOnly seeds a missing child as ended
    // and leaves a live registration untouched.
    createOnly: true,
    status: "ended",
    source: "brim-sync:plans",
    observedAt: nowIso,
  };
}

async function registerSummaryRoot(
  root: string,
  register: AgentsClient["register"],
  nowIso: string,
): Promise<PlanSyncError[]> {
  const sourcePath = path.join(root, "conversation_summaries.db");
  let summaries;
  try {
    summaries = await readAntigravitySummaries(root);
  } catch (error: unknown) {
    return [{ sourcePath, message: errorMessage(error) }];
  }
  const errors: PlanSyncError[] = [];
  for (const [id, summary] of summaries) {
    const registration = childRegistration(id, summary, nowIso);
    if (registration === undefined) continue;
    try {
      await register(registration);
    } catch (error: unknown) {
      errors.push({ sourcePath, message: errorMessage(error) });
    }
  }
  return errors;
}

/**
 * Record `antigravity:<child>` → `antigravity:<parent>` from conversation
 * summaries. Plan file upload is unchanged; this only writes the parent edge.
 */
export async function registerAntigravityChildren(
  home: string,
  client: {
    readonly register?: AgentsClient["register"] | undefined;
  },
  nowIso: string,
): Promise<PlanSyncError[]> {
  const register = client.register?.bind(client);
  if (register === undefined) return [];
  const errors: PlanSyncError[] = [];
  for (const root of defaultHistoryPaths(home).antigravityRoots) {
    errors.push(...(await registerSummaryRoot(root, register, nowIso)));
  }
  return errors;
}
