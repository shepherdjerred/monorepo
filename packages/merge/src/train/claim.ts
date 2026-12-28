import type { SQL } from "bun";

/**
 * The train to work on next. Up to `maxParallelTrains` run CI at once, and only
 * one ever lands. A recovery train waits for none of the others.
 */
export async function claimableTrain(
  sql: SQL,
  maxParallelTrains: number,
): Promise<unknown> {
  const [row] = await sql<unknown[]>`
    SELECT snapshot, claimed, branch_cleaned FROM merge_trains
    WHERE available_at <= clock_timestamp() AND (
      state IN ('landing', 'reconciling', 'unknown', 'landed')
      OR (
        -- Main moves commit by commit while the other train lands.
        state = 'verifying'
        AND (
          ${maxParallelTrains}::int = 1
          OR NOT EXISTS (
            SELECT 1 FROM merge_trains WHERE state IN ('landing', 'reconciling', 'unknown')
          )
        )
      )
      OR (
        state IN ('coalescing', 'assembling')
        AND (
          snapshot->>'incidentId' IS NOT NULL
          OR (
            SELECT count(*) + count(*) FILTER (
              -- Main is about to move, so a new branch would start out stale.
              WHERE other.state IN ('ready', 'landing', 'reconciling', 'unknown')
            )
            FROM merge_trains other
            WHERE other.id <> merge_trains.id
              AND (
                other.state IN ('verifying', 'ready', 'landing', 'reconciling', 'unknown')
                OR (other.state = 'assembling' AND other.claimed = 'assemble')
              )
          ) < ${maxParallelTrains}
        )
      )
      OR (
        state = 'ready'
        AND NOT EXISTS (
          SELECT 1 FROM merge_batches WHERE state IN ('dispatching', 'reconciling', 'unknown')
        )
        AND NOT EXISTS (
          SELECT 1 FROM merge_trains WHERE state IN ('landing', 'reconciling', 'unknown')
        )
        AND (
          snapshot->>'incidentId' IS NOT NULL
          OR NOT EXISTS (
            SELECT 1 FROM merge_trains
            WHERE snapshot->>'incidentId' IS NOT NULL
              AND state IN ('coalescing', 'assembling', 'verifying', 'ready')
          )
        )
      )
      OR (
        state IN ('merged', 'bisected', 'failed', 'cancelled')
        AND branch_name IS NOT NULL
        AND NOT branch_cleaned
      )
    )
    ORDER BY
      (state IN ('landing', 'reconciling', 'unknown')) DESC,
      (snapshot->>'incidentId' IS NOT NULL AND state NOT IN ('merged', 'bisected', 'failed', 'cancelled')) DESC,
      (state = 'ready') DESC,
      (state = 'verifying') DESC,
      (state IN ('assembling', 'coalescing')) DESC,
      -- Give the admitted group its slot ahead of further split siblings.
      (${maxParallelTrains}::int = 2 AND state IN ('assembling', 'coalescing')
        AND snapshot->>'parentTrainId' IS NULL) DESC,
      (state = 'landed') DESC,
      -- A changed base should not put an older split behind every child
      -- created while it verified. Keep the lease and all work priorities.
      COALESCE((
        SELECT birth.recorded_at FROM merge_train_events retry
        JOIN merge_train_events prior ON prior.train_id = retry.train_id
          AND prior.revision = retry.revision - 1
        JOIN merge_train_events birth ON birth.train_id = retry.train_id AND birth.revision = 1
        WHERE ${maxParallelTrains}::int = 2 AND state = 'assembling' AND claimed IS NULL
          AND birth.event = 'bisect-child'
          AND merge_trains.snapshot->>'parentTrainId' IS NOT NULL
          AND merge_trains.snapshot->>'incidentId' IS NULL
          AND retry.train_id = merge_trains.id
          AND retry.revision = (merge_trains.snapshot->>'revision')::int
          AND retry.event = 'stale-base' AND prior.event IN ('claim-verify', 'claim-land')
          AND prior.snapshot->>'baseSha' <> merge_trains.base_sha
          AND prior.snapshot->>'infraRetries' IS NOT DISTINCT FROM retry.snapshot->>'infraRetries'
      ), available_at),
      id
    LIMIT 1`;
  return row;
}
