import { z } from "zod/v4";
import {
  PromotionStateSchema,
  type PromotionState,
} from "#shared/promotion/model.ts";
import { promotionManifest } from "#activities/promotion/manifest.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";
import { redditReplyKey, RedditReplyRecordSchema } from "./ledger.ts";

export const READ_OWNER_SUFFIX = "/read";

function parseExecution(occurrence: string) {
  const separator = occurrence.lastIndexOf("/");
  const runId = z.uuid().safeParse(occurrence.slice(separator + 1));
  if (separator <= 0 || !runId.success) return;
  return { workflowId: occurrence.slice(0, separator), runId: runId.data };
}

export function parseRedditOwner(owner: string) {
  if (owner.endsWith(READ_OWNER_SUFFIX)) {
    const execution = parseExecution(owner.slice(0, -READ_OWNER_SUFFIX.length));
    if (execution !== undefined) return { ...execution, kind: "read" as const };
    return;
  }
  const reply = /\/reply\/([a-z0-9]+)$/u.exec(owner);
  if (reply?.[1] !== undefined) {
    const execution = parseExecution(owner.slice(0, reply.index));
    if (execution === undefined) return;
    return {
      ...execution,
      kind: "reply" as const,
      postId: reply[1],
      targetId: `reddit-outreach-${reply[1]}`,
    };
  }
  const execution = parseExecution(owner);
  if (execution === undefined) return;
  const target = promotionManifest.targets.find(
    ({ id, account }) =>
      account === "reddit" && execution.workflowId === `storm-promotion/${id}`,
  );
  if (target === undefined) return;
  return { ...execution, kind: "standalone" as const, targetId: target.id };
}

type Publisher = Exclude<
  ReturnType<typeof parseRedditOwner>,
  undefined | { kind: "read" }
>;

function matchesWriter(
  target: PromotionState | undefined,
  targetId: string,
  owner: string,
) {
  return (
    target?.targetId === targetId &&
    target.lastOccurrenceId === owner &&
    !target.attempts.some((attempt) => attempt.status === "uncertain")
  );
}

/** A closed Workflow's Activity can still submit. Require durable settlement
 * or fence it against the journal's beforeMutation check on the same object. */
export async function fenceClosedRedditPublisher(
  store: PromotionStore,
  owner: string,
  execution: Publisher,
  signal?: AbortSignal,
) {
  // Never initialize a missing target while looking for evidence.
  const key = `targets/${execution.targetId}.json`;
  const target = await store.read(key, PromotionStateSchema, signal);
  if (
    target === undefined ||
    !matchesWriter(target.value, execution.targetId, owner)
  )
    return false;
  if (target.value.lock !== null) {
    if (
      execution.kind !== "standalone" ||
      target.value.lock.occurrenceId !== owner
    )
      return false;
    // Do not retry against another revision. A concurrent submission checkpoint
    // must keep both locks, and a late publisher must fail its ownership check.
    if (
      !(await store.put(
        key,
        { ...target.value, lock: null },
        target.etag,
        signal,
      ))
    )
      return false;
    const after = await store.read(key, PromotionStateSchema, signal);
    return (
      after?.value.lock === null &&
      matchesWriter(after.value, execution.targetId, owner)
    );
  }
  if (execution.kind === "standalone") return true;

  const reply = await store.read(
    redditReplyKey(execution.postId),
    RedditReplyRecordSchema,
    signal,
  );
  return (
    reply?.value.postId === execution.postId &&
    reply.value.post.id === execution.postId &&
    reply.value.occurrenceId === owner &&
    reply.value.completedAt !== null &&
    (reply.value.status === "verified" || reply.value.status === "blocked")
  );
}
