import { describe, expect, test } from "vitest";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { ScoutNotificationIntentKeySchema } from "#src/pipeline-contracts.ts";
import {
  SCOUT_WORKFLOW_NAMES,
  scoutLakeProjectionWorkflowId,
  scoutNotificationWorkflowId,
} from "#src/identifiers.ts";
import {
  scoutLakeProjectionInputCodec,
  scoutNotificationInputCodec,
} from "#src/workflow-contracts.ts";
import { planMatchFanOutChildren } from "./match-fan-out.ts";

const stage = "prod" as const;
const riotMatchId = RiotMatchIdSchema.parse("NA1_5312279829");
const first = ScoutNotificationIntentKeySchema.parse(
  "postmatch-discord:NA1_5312279829:100000000000000001",
);
const second = ScoutNotificationIntentKeySchema.parse(
  "postmatch-discord:NA1_5312279829:100000000000000002",
);

describe("the post-commit fan-out plan", () => {
  test("names one child per read intent key, plus the lake projection", () => {
    expect(
      planMatchFanOutChildren({
        stage,
        riotMatchId,
        plan: {
          notificationIntentKeys: [first, second],
          lakeProjection: true,
        },
      }),
    ).toEqual([
      {
        family: "notifications",
        workflowType: SCOUT_WORKFLOW_NAMES.notification,
        workflowId: scoutNotificationWorkflowId(stage, first),
        input: scoutNotificationInputCodec.serialize({
          stage,
          intentKey: first,
        }),
      },
      {
        family: "notifications",
        workflowType: SCOUT_WORKFLOW_NAMES.notification,
        workflowId: scoutNotificationWorkflowId(stage, second),
        input: scoutNotificationInputCodec.serialize({
          stage,
          intentKey: second,
        }),
      },
      {
        family: "lakeProjections",
        workflowType: SCOUT_WORKFLOW_NAMES.lakeProjection,
        workflowId: scoutLakeProjectionWorkflowId(stage, riotMatchId),
        input: scoutLakeProjectionInputCodec.serialize({
          stage,
          riotMatchId,
        }),
      },
    ]);
  });

  test("keeps the child IDs derivable from the work itself", () => {
    // Every ID is computed from the intent key or the match id, so a
    // reconciliation sweep that rediscovers the same work collapses onto the
    // execution already driving it instead of racing a duplicate.
    const [notification] = planMatchFanOutChildren({
      stage,
      riotMatchId,
      plan: { notificationIntentKeys: [first], lakeProjection: false },
    });
    expect(notification?.workflowId).toBe(
      `scout-prod-notification-v2-${first}`,
    );
  });

  test("plans nothing when there is nothing committed to promise", () => {
    expect(
      planMatchFanOutChildren({
        stage,
        riotMatchId,
        plan: { notificationIntentKeys: [], lakeProjection: false },
      }),
    ).toEqual([]);
  });
});
