import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { SQL } from "bun";
import { load } from "#src/infrastructure/read.ts";
import { MergeError } from "#src/domain/scheduler.ts";

export async function requireBotRebaseEligible(
  sql: SQL,
  input: { id: string; pr: number; previousHeadSha: string },
): Promise<MergeStatus> {
  const { status } = await load(sql, input.id);
  if (
    status.state !== "needs-action" ||
    status.mode !== "single" ||
    status.members.length !== 1 ||
    status.incidentId !== undefined ||
    status.trainId !== undefined
  ) {
    throw new MergeError(
      "Only an unqueued single routine blocked batch is eligible for bot auto-rebase",
    );
  }
  const member = status.members[0];
  if (member?.pr !== input.pr || member.headSha !== input.previousHeadSha) {
    throw new MergeError("Bot auto-rebase target head mismatch");
  }
  if (status.attempt !== 1) {
    throw new MergeError("Bot auto-rebase is capped at one retry");
  }
  const prior = await sql<unknown[]>`
    SELECT 1 FROM merge_events
    WHERE batch_id = ${status.id}
      AND event IN ('bot-auto-rebase', 'bot-rebase-conflict', 'bot-rebase-expired', 'bot-rebase-unexpected-head')
    LIMIT 1`;
  if (prior.length > 0) {
    throw new MergeError("Bot auto-rebase already settled for batch");
  }
  return status;
}
