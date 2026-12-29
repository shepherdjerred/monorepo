import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { getModel } from "@shepherdjerred/llm-models";
import type { LlmRuntime } from "@shepherdjerred/llm-runtime";
import { generateText, type ModelMessage } from "ai";
import { z } from "zod";
import {
  EditableContextFileSchema,
  IN_FLIGHT_ENTRY_ID_PREFIX,
  entriesToModelMessages,
  estimateEntriesTokens,
  irisMessageToContextEntry,
  modelMessagesToContextEntries,
  parseJsonUnknown,
  sha256,
  type ContextEntry,
} from "#src/brain/context-format.ts";
import {
  computeTurnCostUsd,
  formatMeterLine,
  getModelContextLimits,
  isXlSurchargeTriggered,
  type ModelContextLimits,
} from "#src/brain/context-pricing.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";

const DEFAULT_SYSTEM_OVERHEAD_TOKENS = 14_000;

const ContextMetaSchema = z.object({
  lastWrittenHash: z.string().default(""),
  lastSyncedMessageId: z.string().nullable().default(null),
  turnCount: z.number().int().nonnegative().default(0),
  cumulativeCostUsd: z.number().nonnegative().default(0),
  lastMeterLine: z.string().default(""),
  lastInputTokens: z.number().int().nonnegative().default(0),
  lastEstimatedTokens: z.number().int().nonnegative().default(0),
});
export type ContextMeta = z.infer<typeof ContextMetaSchema>;

export function estimateProjectedInputTokens(
  estimatedTokens: number,
  meta: Pick<ContextMeta, "lastInputTokens" | "lastEstimatedTokens">,
): number {
  const inferredOverhead =
    meta.lastInputTokens > meta.lastEstimatedTokens
      ? Math.min(
          48_000,
          Math.max(8000, meta.lastInputTokens - meta.lastEstimatedTokens),
        )
      : DEFAULT_SYSTEM_OVERHEAD_TOKENS;
  return estimatedTokens + inferredOverhead;
}

export type PreparedContextResult = {
  readonly contextPath: string;
  readonly modelMessages: ModelMessage[];
  readonly entries: readonly ContextEntry[];
  readonly estimatedTokens: number;
  readonly projectedInputTokens: number;
  readonly contextWindow: number;
  readonly limits: ModelContextLimits;
  readonly editedByModel: boolean;
  readonly compacted: boolean;
  readonly writtenHash: string;
  readonly lastSyncedMessageId: string | null;
};

const isInFlightEntry = (entry: ContextEntry): boolean =>
  entry.id?.startsWith(IN_FLIGHT_ENTRY_ID_PREFIX) === true;

async function readDiskContextEntries(
  sessionDir: string,
): Promise<ContextEntry[]> {
  const contextPath = path.join(sessionDir, "context.json");
  if (!(await Bun.file(contextPath).exists())) return [];
  const parsed = EditableContextFileSchema.safeParse(
    parseJsonUnknown(await readFile(contextPath, "utf8")),
  );
  return parsed.success ? [...parsed.data.messages] : [];
}

export async function readContextMeta(
  sessionDir: string,
): Promise<ContextMeta> {
  const metaPath = path.join(sessionDir, "context.meta.json");
  if (!(await Bun.file(metaPath).exists())) return ContextMetaSchema.parse({});
  const parsed = ContextMetaSchema.safeParse(
    parseJsonUnknown(await readFile(metaPath, "utf8")),
  );
  return parsed.success ? parsed.data : ContextMetaSchema.parse({});
}

export async function writeContextPair(
  sessionDir: string,
  entries: readonly ContextEntry[],
  metaPatch: Partial<ContextMeta>,
): Promise<string> {
  const serialized = `${JSON.stringify({ version: 1, messages: entries }, null, 2)}\n`;
  const hash = sha256(serialized);
  await writeFile(path.join(sessionDir, "context.json"), serialized, "utf8");
  const nextMeta: ContextMeta = {
    ...(await readContextMeta(sessionDir)),
    ...metaPatch,
    lastWrittenHash: hash,
  };
  await writeFile(
    path.join(sessionDir, "context.meta.json"),
    `${JSON.stringify(nextMeta, null, 2)}\n`,
    "utf8",
  );
  return hash;
}

export async function compactOlderEntries(input: {
  readonly entries: readonly ContextEntry[];
  readonly config: IrisDaemonConfig;
  readonly llm: LlmRuntime | null;
}): Promise<readonly ContextEntry[]> {
  if (input.entries.length < 6) return input.entries;
  const splitIdx = Math.max(2, Math.floor(input.entries.length * 0.65));
  const older = input.entries.slice(0, splitIdx);
  const recent = input.entries.slice(splitIdx);
  const olderTranscript = older
    .map((item) => `[${item.role}]: ${item.text.slice(0, 2000)}`)
    .join("\n\n");

  let summaryText = olderTranscript.slice(0, 4000);
  if (input.llm !== null) {
    try {
      const res = await generateText({
        model: input.llm.languageModel(input.config.defaultFastModel),
        instructions:
          "Summarize the earlier conversation into crisp bullet points preserving decisions, file paths, open tasks, and user preferences.",
        prompt: olderTranscript.slice(0, 48_000),
        ...input.llm.callOptions({
          workload: "iris.compaction",
          model: input.config.defaultFastModel,
        }),
      });
      if (res.text.trim() !== "") summaryText = res.text.trim();
    } catch {
      // Deterministic fallback summary above stays in place.
    }
  }

  return [
    {
      role: "assistant",
      text: `[Compacted earlier context (${String(older.length)} messages)]\n${summaryText}`,
    },
    ...recent,
  ];
}

export async function mergeDiskContext(input: {
  readonly contextPath: string;
  readonly meta: ContextMeta;
  readonly allProjected: readonly ContextEntry[];
}): Promise<{
  readonly entries: readonly ContextEntry[];
  readonly editedByModel: boolean;
}> {
  if (!(await Bun.file(input.contextPath).exists())) {
    return { entries: input.allProjected, editedByModel: false };
  }
  const raw = await readFile(input.contextPath, "utf8");
  const parsed = EditableContextFileSchema.safeParse(parseJsonUnknown(raw));
  if (!parsed.success) {
    return { entries: input.allProjected, editedByModel: false };
  }
  const editedByModel =
    input.meta.lastWrittenHash !== "" &&
    sha256(raw) !== input.meta.lastWrittenHash;
  const syncIdx =
    input.meta.lastSyncedMessageId === null
      ? -1
      : input.allProjected.findIndex(
          (item) => item.id === input.meta.lastSyncedMessageId,
        );
  if (syncIdx === -1 && !editedByModel) {
    return { entries: input.allProjected, editedByModel: false };
  }
  const appended = syncIdx === -1 ? [] : input.allProjected.slice(syncIdx + 1);
  const diskEntries =
    !editedByModel && appended.length > 0
      ? parsed.data.messages.filter((entry) => !isInFlightEntry(entry))
      : parsed.data.messages;
  return { entries: [...diskEntries, ...appended], editedByModel };
}

export async function prepareContextForTurn(input: {
  readonly config: IrisDaemonConfig;
  readonly sessionDir: string;
  readonly branchMessages: readonly IrisMessage[];
  readonly modelId: string;
  readonly llm: LlmRuntime | null;
}): Promise<PreparedContextResult> {
  const contextPath = path.join(input.sessionDir, "context.json");
  const meta = await readContextMeta(input.sessionDir);
  const allProjected = input.branchMessages.flatMap((msg) => {
    const entry = irisMessageToContextEntry(msg, input.sessionDir);
    return entry === null ? [] : [entry];
  });
  const merged = await mergeDiskContext({ contextPath, meta, allProjected });
  let entries = merged.entries;
  const limits = getModelContextLimits(input.modelId);
  let estimatedTokens = estimateEntriesTokens(entries);
  let projectedInputTokens = estimateProjectedInputTokens(
    estimatedTokens,
    meta,
  );
  let compacted = false;
  if (projectedInputTokens >= limits.autoCompactAtTokens) {
    entries = await compactOlderEntries({
      entries,
      config: input.config,
      llm: input.llm,
    });
    estimatedTokens = estimateEntriesTokens(entries);
    projectedInputTokens = estimateProjectedInputTokens(estimatedTokens, meta);
    compacted = true;
  }
  const lastSyncedMessageId = allProjected.at(-1)?.id ?? null;
  const writtenHash = await writeContextPair(input.sessionDir, entries, {
    lastSyncedMessageId,
  });
  const modelMessages = await entriesToModelMessages(
    entries,
    input.config,
    input.sessionDir,
    input.modelId,
  );
  if (meta.lastMeterLine !== "" && modelMessages.length > 0) {
    modelMessages.push({ role: "user", content: meta.lastMeterLine });
  }
  return {
    contextPath,
    modelMessages,
    entries,
    estimatedTokens,
    projectedInputTokens,
    contextWindow: limits.contextWindow,
    limits,
    editedByModel: merged.editedByModel,
    compacted,
    writtenHash,
    lastSyncedMessageId,
  };
}

export async function checkMidTurnContextEdit(input: {
  readonly config: IrisDaemonConfig;
  readonly sessionDir: string;
  readonly lastWrittenHash: string;
  readonly modelId?: string;
}): Promise<{
  readonly edited: boolean;
  readonly nextHash: string;
  readonly modelMessages?: ModelMessage[];
}> {
  const contextPath = path.join(input.sessionDir, "context.json");
  if (!(await Bun.file(contextPath).exists()))
    return { edited: false, nextHash: input.lastWrittenHash };
  const raw = await readFile(contextPath, "utf8");
  const currentHash = sha256(raw);
  if (currentHash === input.lastWrittenHash)
    return { edited: false, nextHash: input.lastWrittenHash };
  const parsed = EditableContextFileSchema.safeParse(parseJsonUnknown(raw));
  if (!parsed.success)
    return { edited: false, nextHash: input.lastWrittenHash };
  const modelMessages = await entriesToModelMessages(
    parsed.data.messages,
    input.config,
    input.sessionDir,
    input.modelId,
  );
  const meta = await readContextMeta(input.sessionDir);
  await writeFile(
    path.join(input.sessionDir, "context.meta.json"),
    `${JSON.stringify({ ...meta, lastWrittenHash: currentHash }, null, 2)}\n`,
    "utf8",
  );
  return { edited: true, nextHash: currentHash, modelMessages };
}

export async function syncMidTurnContextToDisk(input: {
  readonly sessionDir: string;
  readonly messages: readonly ModelMessage[];
}): Promise<string> {
  const existingEntries = await readDiskContextEntries(input.sessionDir);
  const entries = modelMessagesToContextEntries(input.messages, {
    existingEntries,
    tagInFlight: true,
  });
  return writeContextPair(input.sessionDir, entries, {});
}

function appendTurnMessagesToEntries(
  entries: ContextEntry[],
  turnMessages: readonly IrisMessage[] | undefined,
  assistantMessage: IrisMessage | undefined,
  sessionDir: string,
): void {
  const toAppend =
    turnMessages !== undefined && turnMessages.length > 0
      ? turnMessages
      : assistantMessage === undefined
        ? []
        : [assistantMessage];
  if (toAppend.length > 0) {
    const kept = entries.filter((entry) => !isInFlightEntry(entry));
    entries.splice(0, entries.length, ...kept);
  }
  const existingIds = new Set(
    entries.map((entry) => entry.id).filter((id) => id !== undefined),
  );
  for (const msg of toAppend) {
    if (existingIds.has(msg.id)) continue;
    const asEntry = irisMessageToContextEntry(msg, sessionDir);
    if (asEntry !== null) {
      entries.push(asEntry);
      existingIds.add(msg.id);
    }
  }
}

export async function recordTurnMeterAndContext(input: {
  readonly sessionDir: string;
  readonly assistantMessage: IrisMessage | undefined;
  readonly turnMessages?: readonly IrisMessage[];
  readonly modelId: string;
  readonly inputTokens: number;
  readonly peakInputTokens?: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens?: number;
  readonly outputTokens: number;
  readonly costUsdOverride?: number;
  readonly xlSurchargeOverride?: boolean;
  readonly durationMs: number;
}): Promise<{
  readonly costUsd: number;
  readonly xlSurcharge: boolean;
  readonly meterLine: string;
}> {
  const meta = await readContextMeta(input.sessionDir);
  const entries = await readDiskContextEntries(input.sessionDir);
  appendTurnMessagesToEntries(
    entries,
    input.turnMessages,
    input.assistantMessage,
    input.sessionDir,
  );
  const turn = meta.turnCount + 1;
  const peakInput = input.peakInputTokens ?? input.inputTokens;
  const turnCostUsd =
    input.costUsdOverride ??
    computeTurnCostUsd({
      modelId: input.modelId,
      inputTokens: input.inputTokens,
      cachedInputTokens: input.cachedInputTokens,
      ...(input.cacheWriteTokens === undefined
        ? {}
        : { cacheWriteTokens: input.cacheWriteTokens }),
      outputTokens: input.outputTokens,
    });
  const xlSurcharge =
    input.xlSurchargeOverride ??
    isXlSurchargeTriggered(input.modelId, peakInput);
  const sessionCostUsd = Number(
    (meta.cumulativeCostUsd + turnCostUsd).toFixed(6),
  );
  const estimatedTokens = estimateEntriesTokens(entries);
  const deltaTokens =
    meta.turnCount > 0 ? estimatedTokens - meta.lastEstimatedTokens : undefined;
  const meterLine = formatMeterLine({
    turn,
    modelId: input.modelId,
    estimatedTokens,
    ...(deltaTokens === undefined ? {} : { deltaTokens }),
    contextWindow: getModel(input.modelId)?.contextWindow ?? 200_000,
    inputTokens: peakInput,
    cachedInputTokens: input.cachedInputTokens,
    outputTokens: input.outputTokens,
    sessionCostUsd,
    durationMs: input.durationMs,
  });
  await writeContextPair(input.sessionDir, entries, {
    turnCount: turn,
    cumulativeCostUsd: sessionCostUsd,
    lastMeterLine: meterLine,
    lastInputTokens: peakInput,
    lastEstimatedTokens: estimatedTokens,
    lastSyncedMessageId: input.assistantMessage?.id ?? meta.lastSyncedMessageId,
  });
  return { costUsd: turnCostUsd, xlSurcharge, meterLine };
}
