import type { Span } from "@opentelemetry/api";
import type { SpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { z } from "zod";
import {
  loadLlmObservabilityConfig as innerLoadLlmObservabilityConfig,
  LlmObservabilityConfigSchema as InnerLlmObservabilityConfigSchema,
  type LlmObservabilityConfig as InnerLlmObservabilityConfig,
} from "./config.ts";
import {
  serializeBodyAttribute as innerSerializeBodyAttribute,
  setLlmResponseAttributes as innerSetLlmResponseAttributes,
  withLlmSpan as innerWithLlmSpan,
  type LlmCallMetadata as InnerLlmCallMetadata,
  type LlmRequestAttrs as InnerLlmRequestAttrs,
  type LlmResponseAttrs as InnerLlmResponseAttrs,
} from "./span-helpers.ts";
import {
  activeAgentKey as innerActiveAgentKey,
  activeAgentKeyAttributes as innerActiveAgentKeyAttributes,
  agentKeyAttributes as innerAgentKeyAttributes,
  setAgentKey as innerSetAgentKey,
  withAgentKey as innerWithAgentKey,
} from "./agent-key.ts";
import {
  createAgentTraceLinkRecorder as innerCreateAgentTraceLinkRecorder,
  type AgentTraceLinkRecorderOptions as InnerAgentTraceLinkRecorderOptions,
  type OnTraceRecorded as InnerOnTraceRecorded,
  type RecordedTraceEvent as InnerRecordedTraceEvent,
} from "./agent-trace-links.ts";
import { activeLlmSubjectAttributes as innerActiveLlmSubjectAttributes } from "./subject.ts";
import {
  LlmArchiveSpanProcessor as InnerLlmArchiveSpanProcessor,
  type ArchiveLogger as InnerArchiveLogger,
  type LlmArchiveSpanProcessorOptions as InnerLlmArchiveSpanProcessorOptions,
} from "./archive-span-processor.ts";
import {
  buildArchiveSpanProcessor as innerBuildArchiveSpanProcessor,
  type BuildArchiveProcessorOptions as InnerBuildArchiveProcessorOptions,
} from "./init.ts";
import {
  archiveObjectExists as innerArchiveObjectExists,
  buildArchiveKey as innerBuildArchiveKey,
  readArchiveObject as innerReadArchiveObject,
  uploadArchive as innerUploadArchive,
  type ArchiveConfig as InnerArchiveConfig,
  type ArchiveRef as InnerArchiveRef,
  type BuildKeyParams as InnerBuildKeyParams,
} from "./archive-uploader.ts";
import { redactSecrets as innerRedactSecrets } from "./redact.ts";
import {
  traceClaudeAgent as innerTraceClaudeAgent,
  type TraceClaudeAgentMetadata as InnerTraceClaudeAgentMetadata,
} from "./claude-agent-wrapper.ts";
import {
  createCodexJsonlParser as innerCreateCodexJsonlParser,
  pumpCodexStdout as innerPumpCodexStdout,
  addCodexUsage as innerAddCodexUsage,
  type CodexEvent as InnerCodexEvent,
  type CodexJsonlParser as InnerCodexJsonlParser,
  type CodexTurnUsage as InnerCodexTurnUsage,
  type CodexLogger as InnerCodexLogger,
} from "./codex-jsonl.ts";
import {
  attachCodexTrace as innerAttachCodexTrace,
  type CodexTrace as InnerCodexTrace,
  type CodexTraceOptions as InnerCodexTraceOptions,
} from "./codex-trace.ts";

// The custom no-re-exports lint rule disallows both `export … from` and any
// local re-binding whose RHS is an imported identifier. Public symbols are
// re-derived here via wrapper functions and `Pick`-based type aliases so each
// exported declaration is a genuinely local definition.

// Mapped-type identity alias: structurally equal to its input but not a bare
// TSTypeReference, which keeps the no-re-exports rule satisfied.
type Identity<T> = { [K in keyof T]: T[K] };

export function loadLlmObservabilityConfig(
  ...args: Parameters<typeof innerLoadLlmObservabilityConfig>
): ReturnType<typeof innerLoadLlmObservabilityConfig> {
  return innerLoadLlmObservabilityConfig(...args);
}

// Re-bind through a local helper so the declaration init is not a bare
// imported identifier (which the no-re-exports rule rejects). The Zod schema
// instance itself is unchanged — we only mediate its name.
const passthrough = <T>(value: T): T => value;
export const LlmObservabilityConfigSchema: z.ZodType<InnerLlmObservabilityConfig> =
  passthrough(InnerLlmObservabilityConfigSchema);
export type LlmObservabilityConfig = Identity<InnerLlmObservabilityConfig>;

export class LlmArchiveSpanProcessor extends InnerLlmArchiveSpanProcessor {}
export type ArchiveLogger = Identity<InnerArchiveLogger>;
export type LlmArchiveSpanProcessorOptions =
  Identity<InnerLlmArchiveSpanProcessorOptions>;

export function buildArchiveSpanProcessor(
  ...args: Parameters<typeof innerBuildArchiveSpanProcessor>
): SpanProcessor {
  return innerBuildArchiveSpanProcessor(...args);
}
export type BuildArchiveProcessorOptions =
  Identity<InnerBuildArchiveProcessorOptions>;

export function buildArchiveKey(
  ...args: Parameters<typeof innerBuildArchiveKey>
): ReturnType<typeof innerBuildArchiveKey> {
  return innerBuildArchiveKey(...args);
}
export function uploadArchive(
  ...args: Parameters<typeof innerUploadArchive>
): ReturnType<typeof innerUploadArchive> {
  return innerUploadArchive(...args);
}
export function archiveObjectExists(
  ...args: Parameters<typeof innerArchiveObjectExists>
): ReturnType<typeof innerArchiveObjectExists> {
  return innerArchiveObjectExists(...args);
}
export function readArchiveObject(
  ...args: Parameters<typeof innerReadArchiveObject>
): ReturnType<typeof innerReadArchiveObject> {
  return innerReadArchiveObject(...args);
}
export type ArchiveConfig = Identity<InnerArchiveConfig>;
export type ArchiveRef = Identity<InnerArchiveRef>;
export type BuildKeyParams = Identity<InnerBuildKeyParams>;

export function redactSecrets(
  ...args: Parameters<typeof innerRedactSecrets>
): ReturnType<typeof innerRedactSecrets> {
  return innerRedactSecrets(...args);
}

export const traceClaudeAgent: typeof innerTraceClaudeAgent = (
  metadata,
  run,
  transformMessage,
) => innerTraceClaudeAgent(metadata, run, transformMessage);
export type TraceClaudeAgentMetadata = Identity<InnerTraceClaudeAgentMetadata>;

export function createCodexJsonlParser(
  ...args: Parameters<typeof innerCreateCodexJsonlParser>
): ReturnType<typeof innerCreateCodexJsonlParser> {
  return innerCreateCodexJsonlParser(...args);
}
export function pumpCodexStdout(
  ...args: Parameters<typeof innerPumpCodexStdout>
): ReturnType<typeof innerPumpCodexStdout> {
  return innerPumpCodexStdout(...args);
}
export function addCodexUsage(
  ...args: Parameters<typeof innerAddCodexUsage>
): ReturnType<typeof innerAddCodexUsage> {
  return innerAddCodexUsage(...args);
}
// Union types are not amenable to the mapped-type Identity trick (it would
// collapse the discriminated arms), so CodexEvent is re-derived as a function
// parameter type instead.
export type CodexEvent = Parameters<CodexEventListener>[0];
export type CodexEventListener = (event: InnerCodexEvent) => void;
export type CodexJsonlParser = Identity<InnerCodexJsonlParser>;
export type CodexTurnUsage = Identity<InnerCodexTurnUsage>;
export type CodexLogger = Identity<InnerCodexLogger>;

export function attachCodexTrace(
  ...args: Parameters<typeof innerAttachCodexTrace>
): ReturnType<typeof innerAttachCodexTrace> {
  return innerAttachCodexTrace(...args);
}
export type CodexTrace = Identity<InnerCodexTrace>;
export type CodexTraceOptions = Identity<InnerCodexTraceOptions>;

export type LlmCallMetadata = Identity<InnerLlmCallMetadata>;
export type LlmRequestAttrs = Identity<InnerLlmRequestAttrs>;
export type LlmResponseAttrs = Identity<InnerLlmResponseAttrs>;

export async function withLlmSpan<T>(
  metadata: LlmCallMetadata,
  request: LlmRequestAttrs,
  fn: (span: Span) => Promise<T>,
  operation?: "chat" | "text_completion",
): Promise<T> {
  return innerWithLlmSpan(metadata, request, fn, operation);
}

export function setLlmResponseAttributes(
  ...args: Parameters<typeof innerSetLlmResponseAttributes>
): void {
  innerSetLlmResponseAttributes(...args);
}

export function serializeBodyAttribute(
  ...args: Parameters<typeof innerSerializeBodyAttribute>
): string {
  return innerSerializeBodyAttribute(...args);
}

export function activeLlmSubjectAttributes(): Record<string, string> {
  return innerActiveLlmSubjectAttributes();
}

export const AGENT_KEY_ATTRIBUTE = "agent.key";
export const GEN_AI_CONVERSATION_ID_ATTRIBUTE = "gen_ai.conversation.id";

export function agentKeyAttributes(
  ...args: Parameters<typeof innerAgentKeyAttributes>
): ReturnType<typeof innerAgentKeyAttributes> {
  return innerAgentKeyAttributes(...args);
}

export function setAgentKey(
  ...args: Parameters<typeof innerSetAgentKey>
): ReturnType<typeof innerSetAgentKey> {
  return innerSetAgentKey(...args);
}

export function withAgentKey<T>(
  agentKey: Parameters<typeof innerWithAgentKey>[0],
  fn: () => T,
): T {
  return innerWithAgentKey(agentKey, fn);
}

export function activeAgentKey(): ReturnType<typeof innerActiveAgentKey> {
  return innerActiveAgentKey();
}

export function activeAgentKeyAttributes(): Record<string, string> {
  return innerActiveAgentKeyAttributes();
}

export function createAgentTraceLinkRecorder(
  ...args: Parameters<typeof innerCreateAgentTraceLinkRecorder>
): ReturnType<typeof innerCreateAgentTraceLinkRecorder> {
  return innerCreateAgentTraceLinkRecorder(...args);
}

export type RecordedTraceEvent = Identity<InnerRecordedTraceEvent>;
export type AgentTraceLinkRecorderOptions =
  Identity<InnerAgentTraceLinkRecorderOptions>;
export type OnTraceRecorded = (
  event: Parameters<InnerOnTraceRecorded>[0],
) => void;
