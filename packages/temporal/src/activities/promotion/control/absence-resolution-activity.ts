import { PromotionAbsenceResolutionSchema } from "@shepherdjerred/ops-model/promotion/absence-resolution.ts";
import { withBoundedTemporalReadClient } from "#client";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import { promotionStore } from "#activities/promotion/store.ts";
import { resolvePromotionAbsence } from "./absence-resolution.ts";
import { readBuzzActivityWindow } from "./buzz-activity-window.ts";

/** Strictly below `control`'s 2-minute `startToCloseTimeout`. */
const PROMOTION_ABSENCE_RESOLUTION_DEADLINE_MS = 60_000;

/** Control workers need storage and Temporal reads, never browser/provider credentials. */
export async function resolvePromotionAbsenceActivity(raw: unknown) {
  const request = PromotionAbsenceResolutionSchema.safeParse(raw);
  if (!request.success) throw new Error("Invalid absence resolution request");
  const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  if (namespace !== request.data.namespace)
    throw new Error("Absence resolution namespace mismatch");
  return await withBoundedTemporalReadClient(
    namespace,
    PROMOTION_ABSENCE_RESOLUTION_DEADLINE_MS,
    async (client) =>
      await resolvePromotionAbsence({
        request: request.data,
        namespace,
        target: promotionTarget(request.data.targetId),
        store: promotionStore(),
        now: Date.now,
        readBuzzActivityWindow: async (workflowId, runId) =>
          readBuzzActivityWindow(
            await client.workflow.getHandle(workflowId, runId).fetchHistory(),
          ),
        readOwner: async (workflowId, runId) => {
          const owner = await client.workflow
            .getHandle(workflowId, runId)
            .describe();
          return {
            workflowId: owner.workflowId,
            runId: owner.runId,
            type: owner.type,
            status: owner.status.name,
            closedAt: owner.closeTime?.toISOString() ?? null,
          };
        },
      }),
  );
}
