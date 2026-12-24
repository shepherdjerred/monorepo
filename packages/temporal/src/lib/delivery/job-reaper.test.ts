import {
  V1Job,
  V1JobCondition,
  V1JobSpec,
  V1JobStatus,
  V1ObjectMeta,
  V1PodSpec,
  V1PodTemplateSpec,
} from "@kubernetes/client-node";
import { describe, expect, it, vi } from "vitest";
import { model } from "#lib/k8s-model.ts";
import {
  DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE,
  DELIVERY_PLATFORM_JOBS_NAMESPACE,
  DELIVERY_RECOVERY_INSPECTOR_SERVICE_ACCOUNT,
  DELIVERY_REQUEST_ANNOTATION,
  DELIVERY_WORKER_JOBS_NAMESPACE,
  classifyDeliveryJobCandidate,
  reapSettledDeliveryJobs,
  reapSettledImageRefreshJobs,
  type DeliveryJobReaperNamespace,
} from "./job-reaper.ts";
import {
  isDeploymentSettledForJobReap,
  isImageRefreshIntentSettledForJobReap,
  settledPlatformRecoveryDeploymentId,
} from "./job-reaper/settlement.ts";

function makeJob(options: {
  name: string;
  namespace?: string;
  uid?: string;
  deploymentId?: string;
  serviceAccountName?: string;
  condition?: "Complete" | "Failed" | "Suspended";
  active?: number;
  deleting?: boolean;
  completionTime?: string;
}): V1Job {
  return model(V1Job, {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: model(V1ObjectMeta, {
      name: options.name,
      namespace: options.namespace ?? DELIVERY_WORKER_JOBS_NAMESPACE,
      uid: options.uid ?? `uid-${options.name}`,
      creationTimestamp: new Date("2026-11-01T00:00:00Z"),
      ...(options.deleting === true
        ? { deletionTimestamp: new Date("2026-11-10T00:00:00Z") }
        : {}),
      ...(options.deploymentId === undefined
        ? {}
        : {
            annotations: {
              [DELIVERY_REQUEST_ANNOTATION]: options.deploymentId,
            },
          }),
    }),
    ...(options.serviceAccountName === undefined
      ? {}
      : {
          spec: model(V1JobSpec, {
            template: model(V1PodTemplateSpec, {
              spec: model(V1PodSpec, {
                containers: [],
                serviceAccountName: options.serviceAccountName,
              }),
            }),
          }),
        }),
    status: model(V1JobStatus, {
      ...(options.active === undefined ? {} : { active: options.active }),
      ...(options.completionTime === undefined
        ? {}
        : { completionTime: new Date(options.completionTime) }),
      ...(options.condition === undefined
        ? {}
        : {
            conditions: [
              model(V1JobCondition, {
                type: options.condition,
                status: "True",
              }),
            ],
          }),
    }),
  });
}

function makeDeploymentDetail(options: {
  id: string;
  status?: string;
  recoveryRequired?: boolean;
  handoffAt?: string | null;
  activeDeploymentId?: string | null;
  recoveryIntents?: unknown[];
  contentRecoveries?: unknown[];
  platformRecoveries?: unknown[];
}) {
  return {
    deployment: {
      id: options.id,
      status: options.status ?? "succeeded",
      recoveryRequired: options.recoveryRequired ?? false,
      handoffAt: options.handoffAt ?? null,
    },
    environment: {
      activeDeploymentId: options.activeDeploymentId ?? null,
    },
    recoveryIntents: options.recoveryIntents ?? [],
    contentRecoveries: options.contentRecoveries ?? [],
    platformRecoveries: options.platformRecoveries ?? [],
  };
}

describe("classifyDeliveryJobCandidate", () => {
  it("rejects active, Kueue-suspended, deleting, unannotated, and foreign-namespace Jobs", () => {
    expect(
      classifyDeliveryJobCandidate(
        makeJob({
          name: "job-running",
          deploymentId: "dep-1",
          condition: "Complete",
          active: 1,
        }),
        DELIVERY_WORKER_JOBS_NAMESPACE,
      ),
    ).toBeUndefined();

    expect(
      classifyDeliveryJobCandidate(
        makeJob({
          name: "job-suspended",
          deploymentId: "dep-1",
          condition: "Suspended",
          active: 0,
        }),
        DELIVERY_WORKER_JOBS_NAMESPACE,
      ),
    ).toBeUndefined();

    expect(
      classifyDeliveryJobCandidate(
        makeJob({
          name: "job-deleting",
          deploymentId: "dep-1",
          condition: "Complete",
          deleting: true,
        }),
        DELIVERY_WORKER_JOBS_NAMESPACE,
      ),
    ).toBeUndefined();

    expect(
      classifyDeliveryJobCandidate(
        makeJob({ name: "job-no-annotation", condition: "Complete" }),
        DELIVERY_WORKER_JOBS_NAMESPACE,
      ),
    ).toBeUndefined();

    expect(
      classifyDeliveryJobCandidate(
        makeJob({
          name: "job-wrong-ns",
          namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
          deploymentId: "dep-1",
          condition: "Complete",
        }),
        DELIVERY_WORKER_JOBS_NAMESPACE,
      ),
    ).toBeUndefined();
  });
});

describe("isDeploymentSettledForJobReap", () => {
  it("rejects non-terminal, recoveryRequired, handed-off, active, pending-intent, and unrestored-barrier deployments", () => {
    expect(
      isDeploymentSettledForJobReap(
        "dep-running",
        makeDeploymentDetail({ id: "dep-running", status: "running" }),
      ),
    ).toBe(false);
    expect(
      isDeploymentSettledForJobReap(
        "dep-recovery",
        makeDeploymentDetail({
          id: "dep-recovery",
          status: "failed",
          recoveryRequired: true,
        }),
      ),
    ).toBe(false);
    expect(
      isDeploymentSettledForJobReap(
        "dep-handoff",
        makeDeploymentDetail({
          id: "dep-handoff",
          status: "succeeded",
          handoffAt: "2026-11-17T00:00:00.000Z",
        }),
      ),
    ).toBe(false);
    expect(
      isDeploymentSettledForJobReap(
        "dep-active",
        makeDeploymentDetail({
          id: "dep-active",
          status: "succeeded",
          activeDeploymentId: "dep-active",
        }),
      ),
    ).toBe(false);
    expect(
      isDeploymentSettledForJobReap(
        "dep-pending-v2",
        makeDeploymentDetail({
          id: "dep-pending-v2",
          status: "failed",
          recoveryIntents: [{ outcome: "pending", settledAt: null }],
        }),
      ),
    ).toBe(false);
    expect(
      isDeploymentSettledForJobReap(
        "dep-pending-v1",
        makeDeploymentDetail({
          id: "dep-pending-v1",
          status: "failed",
          platformRecoveries: [{ status: "pending" }],
        }),
      ),
    ).toBe(false);
    expect(
      isDeploymentSettledForJobReap(
        "dep-unrestored-barrier",
        makeDeploymentDetail({
          id: "dep-unrestored-barrier",
          status: "failed",
          contentRecoveries: [
            {
              status: "succeeded",
              dispatchBarrier: { deploymentUID: "uid-1" },
              barrierRestoredAt: null,
            },
          ],
        }),
      ),
    ).toBe(false);
    expect(isDeploymentSettledForJobReap("dep-missing-intents", {})).toBe(
      false,
    );
  });

  it("accepts terminal succeeded, failed, and canceled deployments with settled recovery intents and restored barriers", () => {
    for (const status of ["succeeded", "failed", "canceled"]) {
      expect(
        isDeploymentSettledForJobReap(
          `dep-${status}`,
          makeDeploymentDetail({
            id: `dep-${status}`,
            status,
            recoveryRequired: false,
            recoveryIntents: [
              {
                outcome: "succeeded",
                settledAt: "2026-11-10T01:00:00.000Z",
              },
            ],
            contentRecoveries: [
              {
                status: "succeeded",
                dispatchBarrier: { deploymentUID: "uid-1" },
                barrierRestoredAt: "2026-11-10T01:05:00.000Z",
              },
            ],
          }),
        ),
      ).toBe(true);
    }
  });
});

describe("reapSettledDeliveryJobs", () => {
  it("never deletes active, recoveryRequired, pending-intent, or lookup-failed Jobs", async () => {
    const deleteCalls: unknown[] = [];
    const inspectCalls: string[] = [];
    const details = new Map<string, unknown>([
      [
        "dep-recovery-required",
        makeDeploymentDetail({
          id: "dep-recovery-required",
          status: "failed",
          recoveryRequired: true,
        }),
      ],
      [
        "dep-pending-intent",
        makeDeploymentDetail({
          id: "dep-pending-intent",
          status: "failed",
          recoveryRequired: false,
          recoveryIntents: [{ outcome: "pending", settledAt: null }],
        }),
      ],
    ]);

    const result = await reapSettledDeliveryJobs({
      namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
      jobs: {
        listNamespacedJob: vi.fn(() =>
          Promise.resolve({
            items: [
              makeJob({
                name: "job-active",
                deploymentId: "dep-active",
                condition: "Complete",
                active: 1,
              }),
              makeJob({
                name: "job-queued-suspended",
                deploymentId: "dep-queued",
                condition: "Suspended",
                active: 0,
              }),
              makeJob({
                name: "job-recovery-required",
                deploymentId: "dep-recovery-required",
                condition: "Failed",
                completionTime: "2026-11-01T01:00:00Z",
              }),
              makeJob({
                name: "job-pending-intent",
                deploymentId: "dep-pending-intent",
                condition: "Failed",
                completionTime: "2026-11-01T02:00:00Z",
              }),
              makeJob({
                name: "job-lookup-404",
                deploymentId: "platform/intent-not-a-deployment",
                condition: "Complete",
                completionTime: "2026-11-01T03:00:00Z",
              }),
              makeJob({
                name: "job-lookup-503",
                deploymentId: "dep-api-down",
                condition: "Complete",
                completionTime: "2026-11-01T04:00:00Z",
              }),
            ],
          }),
        ),
        deleteNamespacedJob: vi.fn((request: unknown) => {
          deleteCalls.push(request);
          return Promise.resolve({});
        }),
      },
      inspectDeployment: (deploymentId) => {
        inspectCalls.push(deploymentId);
        if (deploymentId === "platform/intent-not-a-deployment") {
          return Promise.reject(new Error("Delivery API returned HTTP 404"));
        }
        if (deploymentId === "dep-api-down") {
          return Promise.reject(new Error("Delivery API is unreachable"));
        }
        const detail = details.get(deploymentId);
        return detail === undefined
          ? Promise.reject(new Error(`Unexpected lookup ${deploymentId}`))
          : Promise.resolve(detail);
      },
    });

    expect(result).toEqual({
      namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
      scanned: 6,
      candidates: 4,
      deleted: [],
      skippedUnsettled: 4,
    });
    expect(inspectCalls).toEqual([
      "dep-recovery-required",
      "dep-pending-intent",
      "platform/intent-not-a-deployment",
      "dep-api-down",
    ]);
    expect(deleteCalls).toEqual([]);
  });
});

describe("reapSettledDeliveryJobs settled deletion and bounds", () => {
  it("deletes settled succeeded, failed, and canceled Jobs with a Background policy in the request body and deduplicates lookups", async () => {
    const deleteCalls: unknown[] = [];
    const inspectCalls: string[] = [];
    const details = new Map<string, unknown>([
      [
        "dep-settled-failed",
        makeDeploymentDetail({
          id: "dep-settled-failed",
          status: "failed",
          recoveryRequired: false,
          recoveryIntents: [
            { outcome: "succeeded", settledAt: "2026-11-02T00:00:00.000Z" },
          ],
        }),
      ],
      [
        "dep-settled-succeeded",
        makeDeploymentDetail({
          id: "dep-settled-succeeded",
          status: "succeeded",
          recoveryRequired: false,
        }),
      ],
      [
        "dep-settled-canceled",
        makeDeploymentDetail({
          id: "dep-settled-canceled",
          status: "canceled",
          recoveryRequired: false,
        }),
      ],
    ]);

    const result = await reapSettledDeliveryJobs({
      namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
      jobs: {
        listNamespacedJob: () =>
          Promise.resolve({
            items: [
              makeJob({
                name: "job-settled-failed",
                uid: "uid-settled-failed",
                deploymentId: "dep-settled-failed",
                condition: "Failed",
                completionTime: "2026-11-01T00:30:00Z",
              }),
              makeJob({
                name: "job-settled-succeeded-a",
                uid: "uid-settled-a",
                deploymentId: "dep-settled-succeeded",
                condition: "Complete",
                completionTime: "2026-11-01T05:00:00Z",
              }),
              makeJob({
                name: "job-settled-succeeded-b",
                uid: "uid-settled-b",
                deploymentId: "dep-settled-succeeded",
                condition: "Complete",
                completionTime: "2026-11-01T06:00:00Z",
              }),
              makeJob({
                name: "job-settled-canceled",
                uid: "uid-settled-canceled",
                deploymentId: "dep-settled-canceled",
                condition: "Failed",
                completionTime: "2026-11-01T07:00:00Z",
              }),
            ],
          }),
        deleteNamespacedJob: (request) => {
          deleteCalls.push(request);
          return Promise.resolve({});
        },
      },
      inspectDeployment: (deploymentId) => {
        inspectCalls.push(deploymentId);
        const detail = details.get(deploymentId);
        return detail === undefined
          ? Promise.reject(new Error(`Unexpected lookup ${deploymentId}`))
          : Promise.resolve(detail);
      },
    });

    expect(result.deleted).toEqual([
      "job-settled-failed",
      "job-settled-succeeded-a",
      "job-settled-succeeded-b",
      "job-settled-canceled",
    ]);
    expect(inspectCalls).toEqual([
      "dep-settled-failed",
      "dep-settled-succeeded",
      "dep-settled-canceled",
    ]);
    expect(deleteCalls).toEqual([
      {
        namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
        name: "job-settled-failed",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-settled-failed" },
        },
      },
      {
        namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
        name: "job-settled-succeeded-a",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-settled-a" },
        },
      },
      {
        namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
        name: "job-settled-succeeded-b",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-settled-b" },
        },
      },
      {
        namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
        name: "job-settled-canceled",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-settled-canceled" },
        },
      },
    ]);
  });
});

describe("reapSettledDeliveryJobs sweep bounds", () => {
  it.each<DeliveryJobReaperNamespace>([
    DELIVERY_WORKER_JOBS_NAMESPACE,
    DELIVERY_PLATFORM_JOBS_NAMESPACE,
  ])(
    "bounds per-sweep candidates oldest-first and advances past retained unsettled prefixes in %s",
    async (namespace) => {
      const deleted: string[] = [];
      const result = await reapSettledDeliveryJobs({
        namespace,
        maxCandidates: 2,
        sweepIndex: 0,
        jobs: {
          listNamespacedJob: () =>
            Promise.resolve({
              items: [
                makeJob({
                  name: "job-3",
                  namespace,
                  deploymentId: "dep-1",
                  condition: "Complete",
                  completionTime: "2026-11-03T00:00:00Z",
                }),
                makeJob({
                  name: "job-1",
                  namespace,
                  deploymentId: "dep-1",
                  condition: "Complete",
                  completionTime: "2026-11-01T00:00:00Z",
                }),
                makeJob({
                  name: "job-2",
                  namespace,
                  deploymentId: "dep-1",
                  condition: "Complete",
                  completionTime: "2026-11-02T00:00:00Z",
                }),
              ],
            }),
          deleteNamespacedJob: ({ name }) => {
            deleted.push(name);
            return Promise.resolve({});
          },
        },
        inspectDeployment: () =>
          Promise.resolve(
            makeDeploymentDetail({ id: "dep-1", status: "succeeded" }),
          ),
      });

      expect(result.candidates).toBe(2);
      expect(deleted).toEqual(["job-1", "job-2"]);

      const retainedPrefix = Array.from({ length: 100 }, (_, index) =>
        makeJob({
          name: `retained-${String(index).padStart(3, "0")}`,
          namespace,
          deploymentId: "dep-retained",
          condition: "Failed",
          completionTime: `2026-10-01T00:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}Z`,
        }),
      );
      const settledTail = makeJob({
        name: "settled-100",
        namespace,
        deploymentId: "dep-settled",
        condition: "Complete",
        completionTime: "2026-11-15T00:00:00Z",
      });
      const tailDeleted: string[] = [];
      for (const sweepIndex of [0, 1]) {
        await reapSettledDeliveryJobs({
          namespace,
          maxCandidates: 100,
          sweepIndex,
          jobs: {
            listNamespacedJob: () =>
              Promise.resolve({ items: [...retainedPrefix, settledTail] }),
            deleteNamespacedJob: ({ name }) => {
              tailDeleted.push(name);
              return Promise.resolve({});
            },
          },
          inspectDeployment: (deploymentId) =>
            Promise.resolve(
              makeDeploymentDetail({
                id: deploymentId,
                status: deploymentId === "dep-settled" ? "succeeded" : "failed",
                recoveryRequired: deploymentId !== "dep-settled",
              }),
            ),
        });
      }
      expect(tailDeleted).toEqual(["settled-100"]);
    },
  );
});

describe("reapSettledImageRefreshJobs", () => {
  it("fail-closed settlement accepts only terminal image-refresh intent states", () => {
    for (const state of ["succeeded", "failed", "canceled", "superseded"]) {
      expect(
        isImageRefreshIntentSettledForJobReap("intent-1", {
          id: "intent-1",
          state,
        }),
      ).toBe(true);
    }
    for (const state of ["requested", "bound", "unknown"]) {
      expect(
        isImageRefreshIntentSettledForJobReap("intent-1", {
          id: "intent-1",
          state,
        }),
      ).toBe(false);
    }
    expect(
      isImageRefreshIntentSettledForJobReap("intent-1", {
        id: "intent-other",
        state: "succeeded",
      }),
    ).toBe(false);
    expect(isImageRefreshIntentSettledForJobReap("intent-1", null)).toBe(false);
  });

  it("reaps settled terminal image-refresh Jobs and skips bound or missing namespaces", async () => {
    const deleted: string[] = [];
    const settledJob = makeJob({
      name: "delivery-refresh-settled",
      namespace: DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE,
      deploymentId: "intent-settled",
      condition: "Complete",
      completionTime: "2026-11-15T00:00:00Z",
    });
    const boundJob = makeJob({
      name: "delivery-refresh-bound",
      namespace: DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE,
      deploymentId: "intent-bound",
      condition: "Complete",
      completionTime: "2026-11-15T00:01:00Z",
    });

    const result = await reapSettledImageRefreshJobs({
      jobs: {
        listNamespacedJob: () =>
          Promise.resolve({ items: [settledJob, boundJob] }),
        deleteNamespacedJob: ({ name }) => {
          deleted.push(name);
          return Promise.resolve({});
        },
      },
      inspectIntent: (intentId) =>
        Promise.resolve({
          id: intentId,
          state: intentId === "intent-settled" ? "succeeded" : "bound",
        }),
    });

    expect(result).toEqual({
      namespace: DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE,
      scanned: 2,
      candidates: 2,
      deleted: ["delivery-refresh-settled"],
      skippedUnsettled: 1,
    });
    expect(deleted).toEqual(["delivery-refresh-settled"]);

    const missingResult = await reapSettledImageRefreshJobs({
      ignoreMissingNamespace: true,
      jobs: {
        listNamespacedJob: () =>
          Promise.reject(Object.assign(new Error("forbidden"), { code: 403 })),
        deleteNamespacedJob: () => Promise.resolve({}),
      },
      inspectIntent: () => Promise.resolve(null),
    });
    expect(missingResult).toEqual({
      namespace: DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE,
      scanned: 0,
      candidates: 0,
      deleted: [],
      skippedUnsettled: 0,
    });
  });
});

function makePlatformRecoveryDetail(options: {
  id: string;
  deploymentId: string;
  status?: string;
  finishedAt?: string | null;
}) {
  return {
    intent: {
      id: options.id,
      deploymentId: options.deploymentId,
      status: options.status ?? "succeeded",
      finishedAt:
        options.finishedAt === undefined
          ? "2026-12-20T01:00:00.000Z"
          : options.finishedAt,
    },
  };
}

function makePlatformRecoveryJob(options: {
  name: string;
  uid?: string;
  intentId: string;
  condition?: "Complete" | "Failed" | "Suspended";
  active?: number;
  completionTime?: string;
}): V1Job {
  return makeJob({
    name: options.name,
    namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
    ...(options.uid === undefined ? {} : { uid: options.uid }),
    deploymentId: options.intentId,
    serviceAccountName: DELIVERY_RECOVERY_INSPECTOR_SERVICE_ACCOUNT,
    condition: options.condition ?? "Failed",
    ...(options.active === undefined ? {} : { active: options.active }),
    ...(options.completionTime === undefined
      ? {}
      : { completionTime: options.completionTime }),
  });
}

describe("platform-recovery Job classification and settlement predicate", () => {
  it("classifies delivery-recovery-inspector Jobs in delivery-platform-jobs as platform-recovery candidates", () => {
    const recoveryCandidate = classifyDeliveryJobCandidate(
      makePlatformRecoveryJob({
        name: "delivery-recovery-1",
        intentId: "intent-1",
      }),
      DELIVERY_PLATFORM_JOBS_NAMESPACE,
    );
    expect(recoveryCandidate?.kind).toBe("platform-recovery");

    const stageCandidate = classifyDeliveryJobCandidate(
      makeJob({
        name: "delivery-stage-1",
        namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
        deploymentId: "dep-1",
        serviceAccountName: "delivery-stage",
        condition: "Failed",
      }),
      DELIVERY_PLATFORM_JOBS_NAMESPACE,
    );
    expect(stageCandidate?.kind).toBe("deployment");

    const workerCandidate = classifyDeliveryJobCandidate(
      makeJob({
        name: "delivery-worker-1",
        namespace: DELIVERY_WORKER_JOBS_NAMESPACE,
        deploymentId: "dep-1",
        serviceAccountName: DELIVERY_RECOVERY_INSPECTOR_SERVICE_ACCOUNT,
        condition: "Failed",
      }),
      DELIVERY_WORKER_JOBS_NAMESPACE,
    );
    expect(workerCandidate?.kind).toBe("deployment");
  });

  it("fail-closed platform-recovery settlement accepts only settled intents with finishedAt and deploymentId", () => {
    for (const status of ["succeeded", "failed"]) {
      expect(
        settledPlatformRecoveryDeploymentId(
          "intent-1",
          makePlatformRecoveryDetail({
            id: "intent-1",
            deploymentId: "dep-1",
            status,
          }),
        ),
      ).toBe("dep-1");
    }

    const rejectedPayloads: unknown[] = [
      makePlatformRecoveryDetail({
        id: "intent-1",
        deploymentId: "dep-1",
        status: "pending",
      }),
      makePlatformRecoveryDetail({
        id: "intent-1",
        deploymentId: "dep-1",
        status: "canceled",
      }),
      makePlatformRecoveryDetail({
        id: "intent-1",
        deploymentId: "dep-1",
        finishedAt: null,
      }),
      makePlatformRecoveryDetail({
        id: "intent-1",
        deploymentId: "dep-1",
        finishedAt: "   ",
      }),
      makePlatformRecoveryDetail({
        id: "intent-other",
        deploymentId: "dep-1",
      }),
      makePlatformRecoveryDetail({
        id: "intent-1",
        deploymentId: "",
      }),
      null,
      {},
    ];
    for (const payload of rejectedPayloads) {
      expect(
        settledPlatformRecoveryDeploymentId("intent-1", payload),
      ).toBeUndefined();
    }
  });
});

describe("reapSettledDeliveryJobs platform-recovery settled reaping", () => {
  it("reaps settled platform-recovery and stage Jobs in delivery-platform-jobs and deduplicates lookups", async () => {
    const deleteCalls: unknown[] = [];
    const recoveryLookups: string[] = [];
    const deploymentLookups: string[] = [];

    const recoveryDetails = new Map<string, unknown>([
      [
        "intent-settled-succeeded",
        makePlatformRecoveryDetail({
          id: "intent-settled-succeeded",
          deploymentId: "dep-settled",
          status: "succeeded",
        }),
      ],
      [
        "intent-settled-failed",
        makePlatformRecoveryDetail({
          id: "intent-settled-failed",
          deploymentId: "dep-settled",
          status: "failed",
        }),
      ],
    ]);
    const deploymentDetails = new Map<string, unknown>([
      [
        "dep-settled",
        makeDeploymentDetail({
          id: "dep-settled",
          status: "failed",
          recoveryRequired: false,
          platformRecoveries: [{ status: "succeeded" }, { status: "failed" }],
        }),
      ],
      [
        "dep-stage-settled",
        makeDeploymentDetail({
          id: "dep-stage-settled",
          status: "succeeded",
          recoveryRequired: false,
        }),
      ],
    ]);

    const result = await reapSettledDeliveryJobs({
      namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
      jobs: {
        listNamespacedJob: () =>
          Promise.resolve({
            items: [
              makePlatformRecoveryJob({
                name: "delivery-recovery-active",
                intentId: "intent-settled-succeeded",
                active: 1,
                completionTime: "2026-12-20T00:00:00Z",
              }),
              makePlatformRecoveryJob({
                name: "delivery-recovery-suspended",
                intentId: "intent-settled-succeeded",
                condition: "Suspended",
                active: 0,
              }),
              makeJob({
                name: "delivery-stage-settled",
                namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
                uid: "uid-stage-settled",
                deploymentId: "dep-stage-settled",
                serviceAccountName: "delivery-stage",
                condition: "Complete",
                completionTime: "2026-12-20T00:01:00Z",
              }),
              makePlatformRecoveryJob({
                name: "delivery-recovery-settled-a",
                uid: "uid-recovery-a",
                intentId: "intent-settled-succeeded",
                completionTime: "2026-12-20T00:02:00Z",
              }),
              makePlatformRecoveryJob({
                name: "delivery-recovery-settled-a-retry",
                uid: "uid-recovery-a-retry",
                intentId: "intent-settled-succeeded",
                condition: "Complete",
                completionTime: "2026-12-20T00:02:30Z",
              }),
              makePlatformRecoveryJob({
                name: "delivery-recovery-settled-b",
                uid: "uid-recovery-b",
                intentId: "intent-settled-failed",
                completionTime: "2026-12-20T00:03:00Z",
              }),
            ],
          }),
        deleteNamespacedJob: (request) => {
          deleteCalls.push(request);
          return Promise.resolve({});
        },
      },
      inspectPlatformRecovery: (intentId) => {
        recoveryLookups.push(intentId);
        const detail = recoveryDetails.get(intentId);
        return detail === undefined
          ? Promise.reject(new Error("Delivery API returned HTTP 404"))
          : Promise.resolve(detail);
      },
      inspectDeployment: (deploymentId) => {
        deploymentLookups.push(deploymentId);
        const detail = deploymentDetails.get(deploymentId);
        return detail === undefined
          ? Promise.reject(new Error("Delivery API returned HTTP 404"))
          : Promise.resolve(detail);
      },
    });

    expect(result).toEqual({
      namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
      scanned: 6,
      candidates: 4,
      deleted: [
        "delivery-stage-settled",
        "delivery-recovery-settled-a",
        "delivery-recovery-settled-a-retry",
        "delivery-recovery-settled-b",
      ],
      skippedUnsettled: 0,
    });
    expect(recoveryLookups).toEqual([
      "intent-settled-succeeded",
      "intent-settled-failed",
    ]);
    expect(deploymentLookups).toEqual(["dep-stage-settled", "dep-settled"]);
    expect(deleteCalls).toEqual([
      {
        namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
        name: "delivery-stage-settled",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-stage-settled" },
        },
      },
      {
        namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
        name: "delivery-recovery-settled-a",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-recovery-a" },
        },
      },
      {
        namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
        name: "delivery-recovery-settled-a-retry",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-recovery-a-retry" },
        },
      },
      {
        namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
        name: "delivery-recovery-settled-b",
        body: {
          propagationPolicy: "Background",
          preconditions: { uid: "uid-recovery-b" },
        },
      },
    ]);
  });
});

describe("reapSettledDeliveryJobs platform-recovery fail-closed guards", () => {
  it("skips pending, quarantined-parent, barrier-held, 404, and malformed platform-recovery Jobs fail-closed", async () => {
    const deleteNamespacedJob = vi.fn(() => Promise.resolve({}));
    const recoveryDetails = new Map<string, unknown>([
      [
        "intent-pending",
        makePlatformRecoveryDetail({
          id: "intent-pending",
          deploymentId: "dep-settled",
          status: "pending",
          finishedAt: null,
        }),
      ],
      [
        "intent-parent-quarantined",
        makePlatformRecoveryDetail({
          id: "intent-parent-quarantined",
          deploymentId: "dep-recovery-required",
          status: "failed",
        }),
      ],
      [
        "intent-parent-running",
        makePlatformRecoveryDetail({
          id: "intent-parent-running",
          deploymentId: "dep-running",
          status: "succeeded",
        }),
      ],
      [
        "intent-parent-barrier",
        makePlatformRecoveryDetail({
          id: "intent-parent-barrier",
          deploymentId: "dep-barrier",
          status: "succeeded",
        }),
      ],
      [
        "intent-parent-404",
        makePlatformRecoveryDetail({
          id: "intent-parent-404",
          deploymentId: "dep-missing",
          status: "succeeded",
        }),
      ],
      ["intent-malformed", { unexpected: true }],
    ]);
    const deploymentDetails = new Map<string, unknown>([
      [
        "dep-recovery-required",
        makeDeploymentDetail({
          id: "dep-recovery-required",
          status: "failed",
          recoveryRequired: true,
        }),
      ],
      [
        "dep-running",
        makeDeploymentDetail({
          id: "dep-running",
          status: "running",
          recoveryRequired: false,
        }),
      ],
      [
        "dep-barrier",
        makeDeploymentDetail({
          id: "dep-barrier",
          status: "failed",
          recoveryRequired: false,
          contentRecoveries: [
            {
              status: "succeeded",
              dispatchBarrier: { deploymentUID: "uid-1" },
              barrierRestoredAt: null,
            },
          ],
        }),
      ],
    ]);

    const result = await reapSettledDeliveryJobs({
      namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
      jobs: {
        listNamespacedJob: () =>
          Promise.resolve({
            items: [
              makePlatformRecoveryJob({
                name: "job-pending",
                intentId: "intent-pending",
                completionTime: "2026-12-20T00:01:00Z",
              }),
              makePlatformRecoveryJob({
                name: "job-parent-quarantined",
                intentId: "intent-parent-quarantined",
                completionTime: "2026-12-20T00:02:00Z",
              }),
              makePlatformRecoveryJob({
                name: "job-parent-running",
                intentId: "intent-parent-running",
                condition: "Complete",
                completionTime: "2026-12-20T00:03:00Z",
              }),
              makePlatformRecoveryJob({
                name: "job-parent-barrier",
                intentId: "intent-parent-barrier",
                completionTime: "2026-12-20T00:04:00Z",
              }),
              makePlatformRecoveryJob({
                name: "job-parent-404",
                intentId: "intent-parent-404",
                completionTime: "2026-12-20T00:05:00Z",
              }),
              makePlatformRecoveryJob({
                name: "job-recovery-404",
                intentId: "intent-missing-404",
                completionTime: "2026-12-20T00:06:00Z",
              }),
              makePlatformRecoveryJob({
                name: "job-malformed",
                intentId: "intent-malformed",
                completionTime: "2026-12-20T00:07:00Z",
              }),
            ],
          }),
        deleteNamespacedJob,
      },
      inspectPlatformRecovery: (intentId) => {
        const detail = recoveryDetails.get(intentId);
        return detail === undefined
          ? Promise.reject(new Error("Delivery API returned HTTP 404"))
          : Promise.resolve(detail);
      },
      inspectDeployment: (deploymentId) => {
        const detail = deploymentDetails.get(deploymentId);
        return detail === undefined
          ? Promise.reject(new Error("Delivery API returned HTTP 404"))
          : Promise.resolve(detail);
      },
    });

    expect(result).toEqual({
      namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
      scanned: 7,
      candidates: 7,
      deleted: [],
      skippedUnsettled: 7,
    });
    expect(deleteNamespacedJob).not.toHaveBeenCalled();
  });

  it("fails closed on delivery-recovery-inspector Jobs without calling inspectDeployment when inspectPlatformRecovery is omitted", async () => {
    const inspectDeployment = vi.fn(() =>
      Promise.resolve(
        makeDeploymentDetail({ id: "intent-1", status: "succeeded" }),
      ),
    );
    const deleteNamespacedJob = vi.fn(() => Promise.resolve({}));

    const result = await reapSettledDeliveryJobs({
      namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
      jobs: {
        listNamespacedJob: () =>
          Promise.resolve({
            items: [
              makePlatformRecoveryJob({
                name: "delivery-recovery-no-inspector",
                intentId: "intent-1",
                completionTime: "2026-12-20T00:01:00Z",
              }),
            ],
          }),
        deleteNamespacedJob,
      },
      inspectDeployment,
    });

    expect(result).toEqual({
      namespace: DELIVERY_PLATFORM_JOBS_NAMESPACE,
      scanned: 1,
      candidates: 1,
      deleted: [],
      skippedUnsettled: 1,
    });
    expect(inspectDeployment).not.toHaveBeenCalled();
    expect(deleteNamespacedJob).not.toHaveBeenCalled();
  });
});
