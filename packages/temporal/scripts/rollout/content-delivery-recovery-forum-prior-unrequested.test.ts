import { stepRecipeOf } from "@shepherdjerred/delivery/model-contract";
import { expect, test } from "vitest";
import { forumReleaseId } from "#lib/delivery/forum.ts";
import { renderApplication } from "#lib/delivery/model/application.ts";
import {
  forumDeployment,
  forumRecipe,
} from "#lib/delivery/model/forum-testing.ts";
import { digest } from "#lib/delivery/model/testing.ts";
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import { proveForumSyncNeverRequested } from "./content-delivery-recovery-forum-prior-unrequested.ts";

const REFUSED = "refused before any request reached Argo";
const SAFETY_STARTED = "2026-12-22T04:47:48.715Z";
const PRIOR_FINISHED = "2026-12-22T04:38:39Z";

function target(detail: ReturnType<typeof forumDeployment>) {
  const recipe = stepRecipeOf(detail.pipeline.definition, "forum-bundle");
  if (recipe === null) throw new Error("Forum fixture lacks its recipe");
  return {
    job: `storm-forum-release-${forumReleaseId(detail.deployment.id)}`,
    application: renderApplication(detail, recipe),
  };
}

type LastOperation = {
  info?: { name: string; value: string }[] | undefined;
  initiatedBy: { automated?: boolean; username?: string };
};

/** The Application INC-218 left behind: candidate body, prior operation. */
function refusedSync() {
  const failed = forumDeployment(forumRecipe, [
    { key: "step-apply-safety", status: "running" },
    { key: "step-sync", status: "running" },
  ]);
  const safety = failed.stages[0];
  if (safety === undefined) throw new Error("Fixture lacks apply-safety");
  safety.status = "succeeded";
  safety.startedAt = SAFETY_STARTED;
  const prior = forumDeployment(forumRecipe);
  prior.deployment.id = "deployment/accepted-forum";
  const image = prior.versionSet.components["image:storm-forum"];
  if (image === undefined) throw new Error("Fixture lacks its image");
  prior.versionSet.components["image:storm-forum"] = {
    ...image,
    digest: digest("d"),
  };
  const current = target(failed);
  const accepted = target(prior);
  const { source, revision } = accepted.application;
  const pending: unknown = null;
  const syncPolicy: { automated?: { enabled?: boolean } } = {
    automated: { enabled: false },
  };
  const operation: LastOperation = {
    info: [
      {
        name: "ci.sjer.red/request-id",
        value: deliveryOperationId(prior.deployment.id),
      },
    ],
    initiatedBy: { username: "delivery" },
  };
  return {
    failed,
    prior,
    current,
    accepted,
    safety,
    argo: {
      metadata: { uid: "app" },
      operation: pending,
      spec: {
        source: current.application.source,
        syncPolicy,
      },
      status: {
        history: [{ id: 47, revision, source }],
        operationState: {
          phase: "Succeeded",
          finishedAt: PRIOR_FINISHED,
          operation,
          syncResult: {
            revision,
            source,
            resources: [
              { kind: "Job", name: accepted.job, hookPhase: "Succeeded" },
            ],
          },
        },
      },
    },
  };
}

type Fixture = ReturnType<typeof refusedSync>;

function prove({ argo, current, accepted, failed, prior }: Fixture) {
  return proveForumSyncNeverRequested(argo, current, accepted, {
    failed,
    prior,
  });
}

function tagged({ argo }: Fixture) {
  expect(argo.status.operationState.operation.info).toHaveLength(1);
}

function selfHeal({ argo }: Fixture) {
  argo.status.operationState.operation = {
    info: undefined,
    initiatedBy: { automated: true },
  };
}

test.each([
  { scenario: "the prior release's own request", change: tagged },
  { scenario: "an automated self-heal of the prior release", change: selfHeal },
  {
    scenario: "an Application without an automated policy",
    change: ({ argo }: Fixture) => {
      delete argo.spec.syncPolicy.automated;
    },
  },
])(
  "accepts a sync refused before any request after $scenario",
  ({ change }) => {
    const fixture = refusedSync();
    change(fixture);
    expect(prove(fixture)).toEqual({
      uid: "app",
      priorHistoryId: 47,
      operation: `prior/${PRIOR_FINISHED}`,
    });
  },
);

test.each([
  {
    scenario: "a last operation finishing after apply-safety started",
    change: ({ argo }: Fixture) => {
      argo.status.operationState.finishedAt = "2026-12-22T04:47:49Z";
    },
  },
  {
    scenario: "an apply-safety stage that never started",
    change: ({ safety }: Fixture) => {
      safety.startedAt = null;
    },
  },
  {
    scenario: "an unfinished apply-safety stage",
    change: ({ safety }: Fixture) => {
      safety.status = "running";
    },
  },
  {
    scenario: "enabled automation",
    change: ({ argo }: Fixture) => {
      argo.spec.syncPolicy.automated = {};
    },
  },
  {
    scenario: "a foreign deployment's request",
    change: ({ argo }: Fixture) => {
      argo.status.operationState.operation.info = [
        {
          name: "ci.sjer.red/request-id",
          value: deliveryOperationId("deployment/other"),
        },
      ];
    },
  },
  {
    scenario: "an untagged manual sync",
    change: ({ argo }: Fixture) => {
      argo.status.operationState.operation = {
        info: undefined,
        initiatedBy: { username: "admin" },
      };
    },
  },
  {
    scenario: "an operation that synced another source",
    change: ({ argo, current }: Fixture) => {
      argo.status.operationState.syncResult.source = current.application.source;
    },
  },
  {
    scenario: "an operation that synced another revision",
    change: ({ argo }: Fixture) => {
      argo.status.operationState.syncResult.revision = "9.9.9";
    },
  },
  {
    scenario: "history that already records the candidate",
    change: ({ argo, current }: Fixture) => {
      argo.status.history.push({
        id: 48,
        revision: current.application.revision,
        source: current.application.source,
      });
    },
  },
  {
    scenario: "a recorded candidate release Job",
    change: ({ argo, current }: Fixture) => {
      argo.status.operationState.syncResult.resources.push({
        kind: "Job",
        name: current.job,
        hookPhase: "Running",
      });
    },
  },
])("refuses $scenario", ({ change }) => {
  const fixture = refusedSync();
  change(fixture);
  expect(() => prove(fixture)).toThrow(REFUSED);
});

test("refuses a request Argo has accepted but not started", () => {
  const fixture = refusedSync();
  fixture.argo.operation = { sync: {} };
  expect(() => prove(fixture)).toThrow();
});

test.each([
  {
    scenario: "its own request",
    change: ({ argo, failed }: Fixture) => {
      argo.status.operationState.operation.info = [
        {
          name: "ci.sjer.red/request-id",
          value: deliveryOperationId(failed.deployment.id),
        },
      ];
    },
  },
  {
    scenario: "an unsuccessful operation",
    change: ({ argo }: Fixture) => {
      argo.status.operationState.phase = "Failed";
    },
  },
])("leaves $scenario to the owned-operation proof", ({ change }) => {
  const fixture = refusedSync();
  change(fixture);
  expect(prove(fixture)).toBeNull();
});
