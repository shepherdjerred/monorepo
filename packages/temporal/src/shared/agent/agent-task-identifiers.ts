import { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
import type { AgentTaskInput } from "./agent-task.ts";

async function shortSha256(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  const bytes = new Uint8Array(digest);
  return Array.from(bytes.slice(0, 10), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function sanitizeTemporalIdPart(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 48);
}

function materialAgentTaskIdentity(input: AgentTaskInput): string {
  return canonicalJson({
    agentTimeoutMinutes: input.agentTimeoutMinutes,
    allowSelfCancel: input.allowSelfCancel,
    checks: input.checks,
    contractVersion: input.contractVersion,
    cron: input.cron,
    emailSubjectPrefix: input.emailSubjectPrefix,
    maxTurns: input.maxTurns,
    mode: input.mode,
    model: input.model,
    prompt: input.prompt,
    provider: input.provider,
    repo: input.repo,
    runAt: input.runAt,
    scheduleId: input.scheduleId,
    source: input.source,
    title: input.title,
  });
}

export async function agentTaskWorkflowId(
  input: AgentTaskInput,
): Promise<string> {
  const prefix = sanitizeTemporalIdPart(input.title) || "agent-task";
  const key = input.idempotencyKey ?? materialAgentTaskIdentity(input);
  return `agent-task-${prefix}-${await shortSha256(key)}`;
}

export const DYNAMIC_AGENT_TASK_MEMO_KEY = "dynamicAgentTask";

export async function agentTaskScheduleId(
  input: AgentTaskInput,
): Promise<string> {
  if (input.scheduleId !== undefined) return input.scheduleId;
  const prefix = sanitizeTemporalIdPart(input.title) || "agent-task";
  const key = input.idempotencyKey ?? materialAgentTaskIdentity(input);
  return `agent-task-${prefix}-${await shortSha256(key)}`;
}
