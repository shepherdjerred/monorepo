import { z } from "zod";
import { decideArtifactRetention } from "#domain/artifact-retention.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { archiveReferences } from "./references.ts";
import {
  EvaluateArtifactRetentionSchema,
  ROLLBACK_WINDOW_DEFAULT_DAYS,
  type ArtifactRetentionDecision,
  type EvaluateArtifactRetention,
} from "#shared/artifact-retention-contract.ts";

const ClockSchema = z.tuple([z.object({ now: z.date() })]);

/**
 * Delivery's decision on the `delivery-artifacts` objects a caller lists. It
 * reads one snapshot, changes nothing, and deletes nothing: the Temporal
 * retention Workflow acts on it.
 */
export async function evaluateArtifactRetention(
  this: DeliveryContext,
  rawInput: EvaluateArtifactRetention,
): Promise<ArtifactRetentionDecision> {
  const request = EvaluateArtifactRetentionSchema.parse(rawInput);
  const rollbackWindowDays = await this.policy.reclaimWindowDays();
  const { now, references } = await this.database.$transaction(
    async (tx) => {
      const [clock] = ClockSchema.parse(
        await tx.$queryRaw`SELECT now() AS now`,
      );
      return {
        now: clock.now,
        references: await archiveReferences(tx, {
          // Without a confirmed window the decision below deletes nothing.
          rollbackWindowDays:
            rollbackWindowDays ?? ROLLBACK_WINDOW_DEFAULT_DAYS,
        }),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
  return decideArtifactRetention({
    request,
    references,
    evaluatedAt: now,
    rollbackWindowDays,
  });
}
