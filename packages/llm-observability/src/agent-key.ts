import { context, createContextKey, type Context } from "@opentelemetry/api";
import {
  AgentKeySchema,
  type AgentKey,
} from "@shepherdjerred/agent-identity/schema";

const AGENT_KEY_ATTRIBUTE = "agent.key";
const GEN_AI_CONVERSATION_ID_ATTRIBUTE = "gen_ai.conversation.id";
const AGENT_KEY_CONTEXT_KEY = createContextKey("shepherdjerred.agent.key");

/**
 * Validates `agentKey` and returns the canonical OTel attributes that stamp
 * agent identity onto `gen_ai.*` spans.
 */
export function agentKeyAttributes(agentKey: AgentKey): Record<string, string> {
  const parsed = AgentKeySchema.parse(agentKey);
  return {
    [AGENT_KEY_ATTRIBUTE]: parsed,
    [GEN_AI_CONVERSATION_ID_ATTRIBUTE]: parsed,
  };
}

/** Attach an `agentKey` to `ctx` so nested `gen_ai.*` spans carry it. */
export function setAgentKey(ctx: Context, agentKey: AgentKey): Context {
  return ctx.setValue(AGENT_KEY_CONTEXT_KEY, AgentKeySchema.parse(agentKey));
}

/** Run `fn` with `agentKey` attached to the active OpenTelemetry context. */
export function withAgentKey<T>(agentKey: AgentKey, fn: () => T): T {
  return context.with(setAgentKey(context.active(), agentKey), fn);
}

/** Reads the active `agentKey` from OTel context, or `undefined` if absent. */
export function activeAgentKey(): AgentKey | undefined {
  const value = context.active().getValue(AGENT_KEY_CONTEXT_KEY);
  return value === undefined ? undefined : AgentKeySchema.parse(value);
}

/** Resolves an explicit `agentKey` override or falls back to active context. */
export function resolveAgentKey(
  explicit: AgentKey | undefined,
): AgentKey | undefined {
  return explicit === undefined
    ? activeAgentKey()
    : AgentKeySchema.parse(explicit);
}

/** Returns `agent.key` + `gen_ai.conversation.id` for the active key, or `{}`. */
export function activeAgentKeyAttributes(): Record<string, string> {
  const key = activeAgentKey();
  return key === undefined ? {} : agentKeyAttributes(key);
}
