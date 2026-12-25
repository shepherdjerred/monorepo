import { PipelineRevisionSchema } from "#shared/contract.ts";
import { reversibleDeploymentTargets } from "#infrastructure/argo-recovery/quiet.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { wire } from "#infrastructure/delivery-records.ts";

export type FailedRelease = {
  environmentId: string;
  versionSetRevisionId: string;
  pipelineRevisionId: string;
  kind: string;
  recoveryRequired: boolean;
  cancelRequested: boolean;
};

/**
 * Whether automation may request a failed set revision once more, since the
 * fault may have passed (D2): a reversible release, not canceled, holding
 * nothing, that is this revision's only failure on the environment. The second
 * failure ends it, so this cannot loop.
 */
export async function mayRequestAgain(
  this: DeliveryContext,
  last: FailedRelease,
): Promise<boolean> {
  if (
    last.recoveryRequired ||
    last.cancelRequested ||
    !(await this.policy.selfHealEnabled())
  )
    return false;
  const failures = await this.database.deployment.count({
    where: {
      environmentId: last.environmentId,
      versionSetRevisionId: last.versionSetRevisionId,
      status: "failed",
    },
  });
  if (failures > 1) return false;
  const pipeline = await this.database.pipeline.findUniqueOrThrow({
    where: { id: last.pipelineRevisionId },
  });
  const { definition } = PipelineRevisionSchema.parse(wire(pipeline));
  return reversibleDeploymentTargets(definition, last.kind) !== null;
}
