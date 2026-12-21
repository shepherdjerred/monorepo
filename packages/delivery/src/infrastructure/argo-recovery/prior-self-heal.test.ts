import { describe, expect, test } from "vitest";
import rawApplication from "./fixtures/errors-prod-4f74d8cb-application.json" with { type: "json" };
import rawDetail from "./fixtures/errors-prod-4f74d8cb-detail.json" with { type: "json" };
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { DeploymentDetailSchema } from "#shared/contract.ts";

const reason = "Settled by independent Application readback";
const appUid = "a8d6584d-5f7b-4117-a552-2210cb662f7a";

type ResourceEntry = {
  group?: string;
  version?: string;
  kind: string;
  namespace?: string;
  name?: string;
  status?: string;
  health?: { status: string };
};

type SelfHealApplication = Omit<
  typeof rawApplication,
  "metadata" | "status"
> & {
  metadata: (typeof rawApplication)["metadata"] & { uid?: string };
  status: Omit<
    (typeof rawApplication)["status"],
    "operationState" | "resources"
  > & {
    resources: ResourceEntry[];
    operationState: Omit<
      (typeof rawApplication)["status"]["operationState"],
      "operation"
    > & {
      operation: {
        info: { name: string; value: string }[] | null;
        initiatedBy?: { automated?: boolean; username?: string };
      };
    };
  };
};

function detail() {
  return DeploymentDetailSchema.parse(structuredClone(rawDetail));
}

function selfHealApp(
  edit?: (app: SelfHealApplication) => void,
): SelfHealApplication {
  const base = structuredClone(rawApplication);
  const app: SelfHealApplication = {
    ...base,
    metadata: { ...base.metadata, uid: appUid },
    status: {
      ...base.status,
      resources: [...base.status.resources],
      operationState: {
        ...base.status.operationState,
        operation: { info: null, initiatedBy: { automated: true } },
      },
    },
  };
  edit?.(app);
  return app;
}

function inspect(app: unknown, operationId?: string) {
  return createRecoveryInspector({ readApplication: async () => app })(
    detail(),
    operationId === undefined ? { reason } : { operationId, reason },
  );
}

describe("prior automated ArgoCD self-heal readback", () => {
  test("settles an unsynced apply-safety body when last operation was a prior automated self-heal of the accepted release", async () => {
    const evidence = await inspect(selfHealApp(), appUid);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.operationId).toBe(appUid);
    expect(evidence[0]?.summary).toContain(
      "prior request argocd-automated-self-heal/history-51",
    );
    expect(evidence[0]?.summary).toContain("own unsynced apply-safety body");
  });

  test("refuses when supplied operationId does not match the Application UID", async () => {
    await expect(
      inspect(selfHealApp(), "11111111-1111-4111-8111-111111111111"),
    ).rejects.toThrow(
      "does not match the supplied external operation identity",
    );
  });

  test("refuses when automated self-heal finished at or after apply-safety started", async () => {
    const app = selfHealApp((draft) => {
      draft.status.operationState.finishedAt = "2026-12-04T20:00:00Z";
    });
    await expect(inspect(app)).rejects.toThrow(
      "did not finish before this deployment started",
    );
  });

  test("refuses when initiatedBy has a username or automated is false", async () => {
    const manual = selfHealApp((draft) => {
      draft.status.operationState.operation = {
        info: null,
        initiatedBy: { automated: true, username: "admin" },
      };
    });
    await expect(inspect(manual)).rejects.toThrow("not an automated self-heal");

    const notAutomated = selfHealApp((draft) => {
      draft.status.operationState.operation = {
        info: null,
        initiatedBy: { automated: false },
      };
    });
    await expect(inspect(notAutomated)).rejects.toThrow(
      "no unique prior operation identity",
    );
  });

  test("refuses when automated self-heal failed or lacks a UUID metadata.uid", async () => {
    const failed = selfHealApp((draft) => {
      draft.status.operationState.phase = "Failed";
    });
    await expect(inspect(failed)).rejects.toThrow(
      "last automated self-heal did not succeed",
    );

    const badUid = selfHealApp((draft) => {
      draft.metadata.uid = "not-a-uuid";
    });
    await expect(inspect(badUid)).rejects.toThrow(
      "Application metadata.uid is not a UUID",
    );
  });

  test("accepts an OutOfSync Missing or health-omitted candidate Job on an unsynced apply-safety readback", async () => {
    const withMissingJob = selfHealApp((draft) => {
      draft.status.resources.push({
        group: "batch",
        version: "v1",
        kind: "Job",
        namespace: "errors",
        name: "errors-candidate-job",
        status: "OutOfSync",
        health: { status: "Missing" },
      });
    });
    const evidence = await inspect(withMissingJob, appUid);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.operationId).toBe(appUid);

    const withOmittedHealthJob = selfHealApp((draft) => {
      draft.status.resources.push({
        group: "batch",
        version: "v1",
        kind: "Job",
        namespace: "errors",
        name: "errors-candidate-job",
        status: "OutOfSync",
      });
    });
    const crdEvidence = await inspect(withOmittedHealthJob, appUid);
    expect(crdEvidence).toHaveLength(1);
    expect(crdEvidence[0]?.operationId).toBe(appUid);
  });

  test("refuses a Progressing Job on an unsynced apply-safety readback", async () => {
    const withRunningJob = selfHealApp((draft) => {
      draft.status.resources.push({
        group: "batch",
        version: "v1",
        kind: "Job",
        namespace: "errors",
        name: "errors-candidate-job",
        status: "Synced",
        health: { status: "Progressing" },
      });
    });
    await expect(inspect(withRunningJob, appUid)).rejects.toThrow(
      "Application includes an unsettled Job",
    );
  });
});
