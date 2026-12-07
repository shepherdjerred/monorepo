import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { ScoutStage } from "#src/contracts.ts";
import type { ScoutFanOutResult } from "#src/activity-contracts.ts";
import {
  SCOUT_WORKFLOW_NAMES,
  scoutLakeProjectionWorkflowId,
  scoutNotificationWorkflowId,
} from "#src/identifiers.ts";
import {
  scoutLakeProjectionInputCodec,
  scoutNotificationInputCodec,
  type ScoutLakeProjectionInputEnvelope,
  type ScoutNotificationInputEnvelope,
} from "#src/workflow-contracts.ts";

/**
 * The post-commit fan-out, expressed as a plan rather than as starts.
 *
 * `planMatchFanOut` answers which children the durable state calls for; this
 * module turns that answer into the exact child specifications — Workflow
 * Type, Workflow ID and serialized input — that starting them requires. It
 * stays free of `startChild` on purpose so the fan-out decision is a pure
 * function of the durable state, assertable without a Temporal environment.
 */

export type ScoutMatchFanOutChild =
  | {
      readonly family: "notifications";
      readonly workflowType: typeof SCOUT_WORKFLOW_NAMES.notification;
      readonly workflowId: string;
      readonly input: ScoutNotificationInputEnvelope;
    }
  | {
      readonly family: "lakeProjections";
      readonly workflowType: typeof SCOUT_WORKFLOW_NAMES.lakeProjection;
      readonly workflowId: string;
      readonly input: ScoutLakeProjectionInputEnvelope;
    };

/**
 * The children one match's committed state calls for.
 *
 * Notification children come from the intent keys the Activity READ from the
 * durable rows, never from channels the Workflow derived: an intent minted by
 * another producer would be missed, and a key guessed per channel would
 * re-mint one that already exists. The lake projection is one child per match,
 * keyed by the match, so a rediscovery collapses onto it.
 */
export function planMatchFanOutChildren(args: {
  readonly stage: ScoutStage;
  readonly riotMatchId: RiotMatchId;
  readonly plan: ScoutFanOutResult;
}): readonly ScoutMatchFanOutChild[] {
  const notifications = args.plan.notificationIntentKeys.map(
    (intentKey): ScoutMatchFanOutChild => ({
      family: "notifications",
      workflowType: SCOUT_WORKFLOW_NAMES.notification,
      workflowId: scoutNotificationWorkflowId(args.stage, intentKey),
      input: scoutNotificationInputCodec.serialize({
        stage: args.stage,
        intentKey,
      }),
    }),
  );
  if (!args.plan.lakeProjection) {
    return notifications;
  }
  return [
    ...notifications,
    {
      family: "lakeProjections",
      workflowType: SCOUT_WORKFLOW_NAMES.lakeProjection,
      workflowId: scoutLakeProjectionWorkflowId(args.stage, args.riotMatchId),
      input: scoutLakeProjectionInputCodec.serialize({
        stage: args.stage,
        riotMatchId: args.riotMatchId,
      }),
    },
  ];
}
