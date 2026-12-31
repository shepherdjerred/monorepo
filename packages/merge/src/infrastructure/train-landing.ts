import type {
  MergeTrainMember,
  MergeTrainProgress,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { z } from "zod";
import { MergeError } from "#src/domain/scheduler.ts";

const LandingRowSchema = z.object({
  dispatched: z.record(z.string(), z.string().nullable()),
});

const LandedRowSchema = z.object({
  commits: z.array(z.array(z.string())),
});

export async function openLanding(sql: SQL, train: MergeTrainStatus) {
  await sql`INSERT INTO merge_train_landings(train_id, revision)
    VALUES (${train.id}, ${train.revision})`;
}

/** Record one dispatch without moving the train's revision, so the lander's
 * final result still matches its claim. Refuse a claim that has been replaced:
 * a lander that lost its lease must not send anything more. */
export async function recordDispatch(
  sql: SQL,
  progress: MergeTrainProgress,
  current: { status: MergeTrainStatus; claimed: string | null },
): Promise<void> {
  const { status, claimed } = current;
  const { batchId, githubRequestId } = progress.dispatch;
  if (
    claimed !== "land" ||
    status.state !== "landing" ||
    status.attempt !== progress.attempt ||
    status.revision !== progress.revision ||
    !status.members.some(
      (member) => member.batchId === batchId && member.status === "included",
    )
  ) {
    throw new MergeError("Stale train landing progress");
  }
  // A request ID only ever completes a dispatch that was recorded first.
  const updated = await sql<unknown[]>`
    UPDATE merge_train_landings
    SET dispatched = dispatched || jsonb_build_object(
      ${batchId}::text, ${githubRequestId}::text)
    WHERE train_id = ${progress.id} AND revision = ${progress.revision}
      AND (${githubRequestId}::text IS NULL OR jsonb_exists(dispatched, ${batchId}::text))
    RETURNING train_id`;
  if (updated.length !== 1) {
    throw new MergeError("Train landing keeps no dispatch record");
  }
}

/** What the newest landing sent. Null when that landing kept no record: an
 * older worker or an older Hub replica claimed it. */
async function readDispatched(sql: SQL, trainId: string) {
  const [row] = await sql<unknown[]>`
    SELECT dispatched FROM merge_train_landings
    WHERE train_id = ${trainId} AND revision = (
      SELECT max(revision) FROM merge_train_events
      WHERE train_id = ${trainId} AND event = 'claim-land')`;
  return row === undefined ? null : LandingRowSchema.parse(row).dispatched;
}

/** Add the recorded request IDs to the members, and list the batches that
 * provably never reached GitHub. */
export async function landingEvidence(
  sql: SQL,
  train: MergeTrainStatus,
): Promise<{ members: MergeTrainMember[]; undispatched?: string[] }> {
  const dispatched = await readDispatched(sql, train.id);
  if (dispatched === null) return { members: train.members };
  return {
    members: train.members.map((member) => ({
      ...member,
      githubRequestId: dispatched[member.batchId] ?? member.githubRequestId,
    })),
    undispatched: train.members
      .filter(
        (member) =>
          (member.status === "included" ||
            (member.status === "aborted" && member.expectedTreeSha !== null)) &&
          !Object.hasOwn(dispatched, member.batchId),
      )
      .map((member) => member.batchId),
  };
}

/**
 * Where main ends after another train that started from the same commit landed.
 * Undefined when none has, so main can only have moved for another reason.
 */
export async function siblingLandedTip(
  sql: SQL,
  train: MergeTrainStatus,
): Promise<string | undefined> {
  const rows = await sql<unknown[]>`
    SELECT jsonb_path_query_array(snapshot, '$.members[*].landedCommits') AS commits
    FROM merge_trains
    WHERE base_sha = ${train.baseSha} AND id <> ${train.id}
      AND state IN ('landed', 'merged')
    ORDER BY available_at DESC`;
  return rows
    .map((row) => LandedRowSchema.parse(row).commits.flat().at(-1))
    .find((tip) => tip !== undefined);
}
