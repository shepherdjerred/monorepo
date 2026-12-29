import type { CodexEvent } from "./codex-jsonl.ts";

export {
  serializeBodyAttribute,
  setLlmResponseAttributes,
  withLlmSpan,
} from "./span-helpers.ts";
export type {
  LlmCallMetadata,
  LlmRequestAttrs,
  LlmResponseAttrs,
} from "./span-helpers.ts";

export {
  activeAgentKey,
  activeAgentKeyAttributes,
  agentKeyAttributes,
  setAgentKey,
  withAgentKey,
} from "./agent-key.ts";

export { createAgentTraceLinkRecorder } from "./agent-trace-links.ts";
export type {
  AgentTraceLinkRecorderOptions,
  OnTraceRecorded,
  RecordedTraceEvent,
} from "./agent-trace-links.ts";

export { activeLlmSubjectAttributes } from "./subject.ts";

export { readArchiveObject } from "./archive-uploader.ts";
export type { ArchiveConfig } from "./archive-uploader.ts";

export {
  BODY_ATTR_KEYS,
  LlmRedactionSpanProcessor,
  buildRedactionSpanProcessor,
} from "./redaction-span-processor.ts";

export { redactSecrets } from "./redact.ts";

export { traceClaudeAgent } from "./claude-agent-wrapper.ts";
export type { TraceClaudeAgentMetadata } from "./claude-agent-wrapper.ts";

export {
  addCodexUsage,
  createCodexJsonlParser,
  pumpCodexStdout,
} from "./codex-jsonl.ts";
export type {
  CodexEvent,
  CodexJsonlParser,
  CodexLogger,
  CodexTurnUsage,
} from "./codex-jsonl.ts";

export type CodexEventListener = (event: CodexEvent) => void;

export { attachCodexTrace } from "./codex-trace.ts";
export type { CodexTrace, CodexTraceOptions } from "./codex-trace.ts";

export const AGENT_KEY_ATTRIBUTE = "agent.key";
export const GEN_AI_CONVERSATION_ID_ATTRIBUTE = "gen_ai.conversation.id";
