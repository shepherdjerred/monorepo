import { stat } from "node:fs/promises";
import path from "node:path";
import type { HistoryPaths } from "#lib/history/paths.ts";
import {
  INDEXED_MESSAGE_PARSE_LIMIT,
  makeHistoryDocument,
  openingPrompt,
  parseConversationEnvelope,
} from "#lib/history/query/messages.ts";
import { parseRecord, stringValue } from "#lib/history/query/text.ts";
import { textLines } from "#lib/history/sources/jsonl.ts";
import {
  createStagedScanner,
  failedScanResult,
  filesUnder,
  firstText,
  fullScanResult,
  incrementalResult,
  planFileScan,
  sourceReadResult,
  sourceResult,
  type StagedScan,
} from "#lib/history/sources-shared.ts";
import type {
  HistoryDocument,
  HistoryMessage,
  HistoryMessageRole,
  HistoryRecord,
  HistorySource,
  HistorySourceReadResult,
} from "#lib/history/types.ts";
import { parseCodexRolloutUsage } from "./codex-usage.ts";

/**
 * Codex sessions read straight from rollout JSONL, one document per file.
 *
 * The local Codex source takes message text from Codex's own
 * `thread_history_*.sqlite` and only usage from rollouts. Mirrored machines
 * ship rollouts alone, so this reader builds the whole document — messages,
 * workspace, runtime id and usage — from the rollout itself.
 */

const NAME = "codex-mirror";

type Rollout = {
  readonly messages: readonly HistoryMessage[];
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly runtimeId: string | null;
  readonly workspace: string | null;
  readonly gitBranch: string | null;
};

/** Injected context and instructions Codex records as user turns. */
function isInjectedUserText(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith("<") || trimmed.startsWith("# AGENTS.md");
}

function contentText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;
  const parts = value.flatMap((block: unknown) => {
    const record = parseRecord(block);
    const text = record === null ? null : stringValue(record["text"]);
    return text === null ? [] : [text];
  });
  return parts.length === 0 ? null : parts.join("\n");
}

function itemMessage(
  payload: Record<string, unknown>,
): { role: HistoryMessageRole; text: string; toolName?: string } | null {
  const type = stringValue(payload["type"]);
  switch (type ?? "") {
    case "message":
      return conversationMessage(payload);
    case "function_call":
    case "custom_tool_call": {
      const name = stringValue(payload["name"]) ?? "tool";
      const input =
        stringValue(payload["arguments"]) ?? stringValue(payload["input"]);
      return {
        role: "tool",
        text: input === null ? name : `${name} ${input}`,
        toolName: name,
      };
    }
    case "function_call_output":
    case "custom_tool_call_output": {
      const text = contentText(payload["output"]);
      return text === null ? null : { role: "tool", text };
    }
    default:
      return null;
  }
}

function conversationMessage(
  payload: Record<string, unknown>,
): { role: HistoryMessageRole; text: string } | null {
  const role = stringValue(payload["role"]);
  const text = contentText(payload["content"]);
  if (text === null) return null;
  const keep =
    role === "assistant" || (role === "user" && !isInjectedUserText(text));
  return keep ? { role: role === "user" ? "user" : "assistant", text } : null;
}

type RolloutState = {
  messages: HistoryMessage[];
  createdAt: string | null;
  updatedAt: string | null;
  runtimeId: string | null;
  workspace: string | null;
  gitBranch: string | null;
};

function applyRecord(
  state: RolloutState,
  record: Record<string, unknown>,
  maxCharacters: number,
): void {
  const payload = parseRecord(record["payload"]);
  if (payload === null) return;
  const timestamp = stringValue(record["timestamp"]);
  if (timestamp !== null) {
    state.createdAt ??= timestamp;
    state.updatedAt = timestamp;
  }
  const type = stringValue(record["type"]);
  if (type === "session_meta") {
    state.runtimeId ??=
      stringValue(payload["id"]) ?? stringValue(payload["session_id"]);
    state.workspace ??= stringValue(payload["cwd"]);
    state.gitBranch ??= stringValue(parseRecord(payload["git"])?.["branch"]);
    return;
  }
  if (type !== "response_item") return;
  const item = itemMessage(payload);
  if (item === null) return;
  const parsed = parseConversationEnvelope(
    item.text,
    item.role,
    timestamp,
    maxCharacters,
  );
  const toolName = item.toolName;
  state.messages.push(
    ...(toolName === undefined
      ? parsed
      : parsed.map((entry) => ({ ...entry, toolName }))),
  );
}

async function readRollout(
  file: string,
  maxCharacters = Number.POSITIVE_INFINITY,
): Promise<Rollout> {
  const state: RolloutState = {
    messages: [],
    createdAt: null,
    updatedAt: null,
    runtimeId: null,
    workspace: null,
    gitBranch: null,
  };
  let lineNumber = 0;
  for await (const line of textLines(file)) {
    lineNumber += 1;
    if (line.trim().length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error: unknown) {
      throw new Error(
        `Malformed Codex rollout line ${String(lineNumber)} in ${file}`,
        { cause: error },
      );
    }
    const record = parseRecord(value);
    if (record !== null) applyRecord(state, record, maxCharacters);
  }
  return state;
}

async function parseRolloutDocument(
  file: string,
  sessionsDir: string,
): Promise<HistoryDocument> {
  const rollout = await readRollout(file, INDEXED_MESSAGE_PARSE_LIMIT);
  const usage = await parseCodexRolloutUsage(file);
  const info = await stat(file);
  const fallback = new Date(info.mtimeMs).toISOString();
  return makeHistoryDocument(
    {
      source: NAME,
      sourceId: path.relative(sessionsDir, file),
      title: firstText(
        openingPrompt(rollout.messages) ?? path.basename(file, ".jsonl"),
        "Codex session",
      ),
      path: file,
      workspace: rollout.workspace,
      gitBranch: rollout.gitBranch,
      agent: "Codex",
      createdAt: rollout.createdAt ?? fallback,
      updatedAt: rollout.updatedAt ?? fallback,
      runtimeId: rollout.runtimeId,
      usageEvents: usage.events,
    },
    rollout.messages,
  );
}

const MAX_CORRUPT_DIAGNOSTIC_SAMPLES = 5;

type CorruptRolloutFile = {
  readonly relativePath: string;
  readonly message: string;
  readonly error: unknown;
};

function formatCorruptRolloutWarning(
  corruptFiles: readonly CorruptRolloutFile[],
): string {
  const sample = corruptFiles
    .slice(0, MAX_CORRUPT_DIAGNOSTIC_SAMPLES)
    .map((entry) => `${entry.relativePath} (${entry.message})`)
    .join("; ");
  const extra =
    corruptFiles.length > MAX_CORRUPT_DIAGNOSTIC_SAMPLES
      ? ` (+${String(corruptFiles.length - MAX_CORRUPT_DIAGNOSTIC_SAMPLES)} more)`
      : "";
  return `Skipped ${String(corruptFiles.length)} corrupt Codex rollout file(s): ${sample}${extra}`;
}

async function scanRollouts(
  paths: HistoryPaths,
  previous: ReadonlyMap<string, string> | null,
  force: boolean,
): Promise<StagedScan<ReadonlyMap<string, string>>> {
  const sessionsDir = paths.codexSessionsDir;
  let files: string[];
  try {
    files = await filesUnder(sessionsDir, ".jsonl");
  } catch (error: unknown) {
    return {
      result: failedScanResult(NAME, "unreadable-dir", error),
      staged: null,
    };
  }
  if (files.length === 0) {
    return {
      result: await sourceResult(NAME, files, () => []),
      staged: new Map(),
    };
  }
  const plan = await planFileScan(files, previous, force);
  const documents: HistoryDocument[] = [];
  const corruptFiles: CorruptRolloutFile[] = [];
  const healthySignatures =
    previous === null || plan.full
      ? new Map<string, string>()
      : new Map<string, string>(previous);
  for (const file of plan.parseFiles) {
    try {
      documents.push(await parseRolloutDocument(file, sessionsDir));
      const signature = plan.signatures.get(file);
      if (signature !== undefined) {
        healthySignatures.set(file, signature);
      }
    } catch (error: unknown) {
      healthySignatures.delete(file);
      corruptFiles.push({
        relativePath: path.relative(sessionsDir, file),
        message: error instanceof Error ? error.message : String(error),
        error,
      });
    }
  }
  if (healthySignatures.size === 0 && corruptFiles.length > 0) {
    return {
      result: failedScanResult(NAME, plan.fingerprint, corruptFiles[0]?.error),
      staged: null,
    };
  }
  const sourceIds = [...healthySignatures.keys()]
    .map((file) => path.relative(sessionsDir, file))
    .sort((a, b) => a.localeCompare(b));
  const baseResult = plan.full
    ? fullScanResult(NAME, documents, sourceIds, plan.fingerprint)
    : incrementalResult(NAME, documents, sourceIds, plan.fingerprint);
  return {
    result:
      corruptFiles.length === 0
        ? baseResult
        : {
            ...baseResult,
            warnings: [formatCorruptRolloutWarning(corruptFiles)],
          },
    staged: healthySignatures,
  };
}

async function readRollouts(
  _paths: HistoryPaths,
  records: readonly HistoryRecord[],
): Promise<HistorySourceReadResult> {
  return sourceReadResult(
    NAME,
    records.map((record) => record.sourceId),
    async () => {
      const messages = new Map<string, readonly HistoryMessage[]>();
      for (const record of records) {
        const rollout = await readRollout(record.path);
        messages.set(record.sourceId, rollout.messages);
      }
      return messages;
    },
  );
}

export function createCodexRolloutSource(): HistorySource {
  return {
    name: NAME,
    label: "Codex",
    ...createStagedScanner(scanRollouts),
    read: readRollouts,
  };
}
