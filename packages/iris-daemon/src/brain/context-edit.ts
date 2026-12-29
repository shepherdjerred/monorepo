import path from "node:path";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type { LlmRuntime } from "@shepherdjerred/llm-runtime";
import {
  estimateEntriesTokens,
  irisMessageToContextEntry,
  type ContextEntry,
} from "#src/brain/context-format.ts";
import { getModelContextLimits } from "#src/brain/context-pricing.ts";
import {
  compactOlderEntries,
  estimateProjectedInputTokens,
  mergeDiskContext,
  readContextMeta,
  writeContextPair,
} from "#src/brain/context-manager.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";

export type ContextInspectorEntry = {
  readonly index: number;
  readonly id: string | null;
  readonly role: "user" | "assistant";
  readonly preview: string;
  readonly charCount: number;
  readonly estimatedTokens: number;
  readonly attachmentCount: number;
  readonly isCompactedSummary: boolean;
};

export type ContextSnapshot = {
  readonly entries: readonly ContextInspectorEntry[];
  readonly activeMessageIds: readonly string[];
  readonly estimatedTokens: number;
  readonly projectedInputTokens: number;
  readonly lastInputTokens: number;
  readonly contextWindow: number;
  readonly xlThresholdTokens: number | null;
  readonly xlInputMultiplier: number | null;
  readonly xlOutputMultiplier: number | null;
  readonly autoCompactAtTokens: number;
};

export type ContextMutationResult = {
  readonly removedCount: number;
  readonly remainingCount: number;
  readonly estimatedTokens: number;
};

function projectBranchEntries(
  branchMessages: readonly IrisMessage[],
  sessionDir: string,
): ContextEntry[] {
  const projected: ContextEntry[] = [];
  for (const msg of branchMessages) {
    const entry = irisMessageToContextEntry(msg, sessionDir);
    if (entry !== null) projected.push(entry);
  }
  return projected;
}

async function loadEffectiveContext(options: {
  readonly sessionDir: string;
  readonly branchMessages: readonly IrisMessage[];
}): Promise<{
  readonly entries: readonly ContextEntry[];
  readonly latestProjectedId: string | null;
}> {
  const contextPath = path.join(options.sessionDir, "context.json");
  const meta = await readContextMeta(options.sessionDir);
  const allProjected = projectBranchEntries(
    options.branchMessages,
    options.sessionDir,
  );
  const merged = await mergeDiskContext({ contextPath, meta, allProjected });
  return {
    entries: merged.entries,
    latestProjectedId: allProjected.at(-1)?.id ?? meta.lastSyncedMessageId,
  };
}

function summarizeEntryPreview(text: string): string {
  const clean = text.replaceAll(/\s+/gu, " ").trim();
  if (clean.length <= 220) return clean;
  return `${clean.slice(0, 217)}…`;
}

export async function inspectSessionContext(options: {
  readonly sessionDir: string;
  readonly branchMessages: readonly IrisMessage[];
  readonly modelId: string;
}): Promise<ContextSnapshot> {
  const { entries } = await loadEffectiveContext(options);
  const meta = await readContextMeta(options.sessionDir);
  const limits = getModelContextLimits(options.modelId);
  const activeMessageIds: string[] = [];
  const items: ContextInspectorEntry[] = entries.map((entry, index) => {
    if (entry.id !== undefined) activeMessageIds.push(entry.id);
    return {
      index,
      id: entry.id ?? null,
      role: entry.role,
      preview: summarizeEntryPreview(entry.text),
      charCount: entry.text.length,
      estimatedTokens: estimateEntriesTokens([entry]),
      attachmentCount: entry.images?.length ?? 0,
      isCompactedSummary: entry.text.startsWith("[Compacted earlier context"),
    };
  });

  const estimatedTokens = estimateEntriesTokens(entries);
  return {
    entries: items,
    activeMessageIds,
    estimatedTokens,
    projectedInputTokens: estimateProjectedInputTokens(estimatedTokens, meta),
    lastInputTokens: meta.lastInputTokens,
    contextWindow: limits.contextWindow,
    xlThresholdTokens: limits.xlThresholdTokens,
    xlInputMultiplier: limits.xlInputMultiplier,
    xlOutputMultiplier: limits.xlOutputMultiplier,
    autoCompactAtTokens: limits.autoCompactAtTokens,
  };
}

export async function removeSessionContextEntries(options: {
  readonly sessionDir: string;
  readonly branchMessages: readonly IrisMessage[];
  readonly indices?: readonly number[] | undefined;
  readonly messageIds?: readonly string[] | undefined;
}): Promise<ContextMutationResult> {
  const { entries, latestProjectedId } = await loadEffectiveContext(options);
  const indexSet = new Set(options.indices);
  const idSet = new Set(options.messageIds);

  const kept = entries.filter((entry, idx) => {
    if (indexSet.has(idx)) return false;
    if (entry.id !== undefined && idSet.has(entry.id)) return false;
    return true;
  });

  const removedCount = entries.length - kept.length;
  await writeContextPair(options.sessionDir, kept, {
    lastSyncedMessageId: latestProjectedId,
    ...(kept.length === 0
      ? {
          lastMeterLine: "",
          turnCount: 0,
          lastInputTokens: 0,
          lastEstimatedTokens: 0,
        }
      : {}),
  });

  return {
    removedCount,
    remainingCount: kept.length,
    estimatedTokens: estimateEntriesTokens(kept),
  };
}

export async function clearSessionContext(options: {
  readonly sessionDir: string;
  readonly branchMessages: readonly IrisMessage[];
}): Promise<ContextMutationResult> {
  const { entries, latestProjectedId } = await loadEffectiveContext(options);
  await writeContextPair(options.sessionDir, [], {
    lastSyncedMessageId: latestProjectedId,
    lastMeterLine: "",
    turnCount: 0,
    lastInputTokens: 0,
    lastEstimatedTokens: 0,
  });
  return {
    removedCount: entries.length,
    remainingCount: 0,
    estimatedTokens: 0,
  };
}

export async function compactSessionContextNow(options: {
  readonly config: IrisDaemonConfig;
  readonly sessionDir: string;
  readonly branchMessages: readonly IrisMessage[];
  readonly llm: LlmRuntime | null;
}): Promise<ContextMutationResult> {
  const { entries, latestProjectedId } = await loadEffectiveContext(options);
  if (entries.length < 6) {
    return {
      removedCount: 0,
      remainingCount: entries.length,
      estimatedTokens: estimateEntriesTokens(entries),
    };
  }
  const compacted = await compactOlderEntries({
    entries,
    config: options.config,
    llm: options.llm,
  });
  await writeContextPair(options.sessionDir, compacted, {
    lastSyncedMessageId: latestProjectedId,
  });
  return {
    removedCount: Math.max(0, entries.length - compacted.length),
    remainingCount: compacted.length,
    estimatedTokens: estimateEntriesTokens(compacted),
  };
}
