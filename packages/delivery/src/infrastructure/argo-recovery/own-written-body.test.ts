import { describe, expect, test } from "vitest";
import rawApplication from "./fixtures/errors-prod-4f74d8cb-application.json" with { type: "json" };
import rawDetail from "./fixtures/errors-prod-4f74d8cb-detail.json" with { type: "json" };
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { DeploymentDetailSchema } from "#shared/contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";

/**
 * errors/prod 4f74d8cb (AI-1251, INC-20): apply-safety wrote the frozen
 * `image:errors` 2.0.0-1021227 digest into `spec.source`, then refused on a
 * charts DNS ComparisonError (AI-1112) before any sync. History 51 still
 * holds the accepted @92e4f8 body. Captured read-only on 2026-12-04 from
 * `toolkit deploy status` and the live `errors` Application.
 */
const reason = "Settled automatically by independent Application readback";
const priorOperationId = "3bebec6c-acd4-4d6f-bb5e-7b4e4cb866cf";
const acceptedImage =
  "docker.io/shepherdjerred/errors@sha256:92e4f8de1c1f6e6516adeaf568ebe2fb5d169ef8fa1c7c324a634d3abbd87135";

type Application = typeof rawApplication;

function detail() {
  return DeploymentDetailSchema.parse(structuredClone(rawDetail));
}

function application(edit?: (app: Application) => void) {
  const app = structuredClone(rawApplication);
  edit?.(app);
  return app;
}

function inspect(app: unknown, operationId?: string, input = detail()) {
  return createRecoveryInspector({ readApplication: async () => app })(
    input,
    operationId === undefined ? { reason } : { operationId, reason },
  );
}

function setImage(
  source: { helm: { parameters: { value: string }[] } },
  value: string,
) {
  const parameter = source.helm.parameters[0];
  if (parameter === undefined) throw new Error("Expected an image parameter");
  parameter.value = value;
}

describe("never-synced reader on errors/prod 4f74d8cb's own apply-safety body", () => {
  test("settles the written, never-synced body with readback evidence", async () => {
    const evidence = await inspect(application(), priorOperationId);
    expect(evidence).toEqual([
      {
        kind: "reconciliation",
        operationId: priorOperationId,
        summary: expect.stringContaining(
          "is this deployment's own unsynced apply-safety body (version set 42f80a7f-8d9d-4b11-8d60-29137826f5ad); history 51",
        ),
      },
    ]);
    expect(evidence[0]?.summary).toContain(
      "previous accepted version set 41c9a1a8-8118-49d1-ba0f-7b0c44e639ad",
    );
    expect(await inspect(application())).toHaveLength(1);
  });

  test("still settles the restored history body", async () => {
    const restored = application((app) => {
      setImage(app.spec.source, acceptedImage);
    });
    const evidence = await inspect(restored, priorOperationId);
    expect(evidence[0]?.summary).toContain("spec.source matches history 51");
  });

  const refusals: [string, string, (app: Application) => void][] = [
    [
      "a body that is not this deployment's selection",
      "differs from this deployment's rendered selection",
      (app) => {
        setImage(
          app.spec.source,
          `docker.io/shepherdjerred/errors@sha256:${"0".repeat(64)}`,
        );
      },
    ],
    [
      "an extra written parameter",
      "differs from this deployment's rendered selection",
      (app) => {
        app.spec.source.helm.parameters.push({
          forceString: true,
          name: "delivery.images.other",
          value: acceptedImage,
        });
      },
    ],
    [
      "a different chart revision",
      "differs from this deployment's rendered selection",
      (app) => {
        app.spec.source.targetRevision = "2.0.0-1020262";
      },
    ],
    [
      "automated sync on the written body",
      "automated sync is enabled",
      (app) => {
        app.spec.syncPolicy.automated.enabled = true;
      },
    ],
    [
      "an automated policy with the enabled flag omitted",
      "automated sync is enabled",
      (app) => {
        Reflect.deleteProperty(app.spec.syncPolicy.automated, "enabled");
      },
    ],
    [
      "an automated policy with a null enabled flag",
      "automated sync is enabled",
      (app) => {
        Object.assign(app.spec.syncPolicy.automated, { enabled: null });
      },
    ],
    [
      "a last operation that finished after apply-safety started",
      "not before apply-safety started",
      (app) => {
        app.status.operationState.finishedAt = "2026-12-03T17:12:40Z";
      },
    ],
    [
      "a last operation that did not sync the latest history source",
      "did not sync history 51",
      (app) => {
        setImage(app.status.operationState.syncResult.source, "other");
      },
    ],
    [
      "an unsuccessful last operation with a matching source",
      "did not sync history 51",
      (app) => {
        app.status.operationState.phase = "Failed";
      },
    ],
    [
      "a multi-source Application",
      "single-source sync policy or last sync result is unreadable",
      (app) => {
        Object.assign(app.spec, { sources: [app.spec.source] });
      },
    ],
    [
      "a latest history entry that is not the previous accepted selection",
      "not the previous accepted selection",
      (app) => {
        for (const entry of app.status.history)
          setImage(entry.source, "docker.io/shepherdjerred/errors@sha256:x");
        setImage(
          app.status.operationState.syncResult.source,
          "docker.io/shepherdjerred/errors@sha256:x",
        );
      },
    ],
    [
      "a pending operation",
      "its work is unsettled",
      (app) => {
        Object.assign(app, { operation: { sync: {} } });
      },
    ],
    [
      "a running operation",
      "its work is unsettled",
      (app) => {
        app.status.operationState.phase = "Running";
      },
    ],
    [
      "this deployment's own request on the last operation",
      "without a recorded sync step",
      (app) => {
        const request = app.status.operationState.operation.info[0];
        if (request === undefined) throw new Error("Expected a request id");
        request.value = deliveryOperationId(rawDetail.deployment.id);
      },
    ],
    [
      "another environment's annotation",
      "Argo ownership of errors differs",
      (app) => {
        app.metadata.annotations["delivery.shepherdjerred.com/environment"] =
          "errors/beta";
      },
    ],
  ];

  test.each(refusals)("refuses %s", async (_name, why, edit) => {
    await expect(inspect(application(edit))).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining(why),
    });
  });

  test("refuses without a previous accepted selection or an own apply-safety stage", async () => {
    await expect(
      inspect(application(), undefined, {
        ...detail(),
        previousAcceptedVersionSet: null,
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("not the previous accepted selection"),
    });
    const foreign = detail();
    foreign.stages = foreign.stages.map((stage) => ({
      ...stage,
      deploymentId: "821f898b-015c-4b49-937e-fb418f3ccd7f",
    }));
    await expect(
      inspect(application(), undefined, foreign),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("no apply-safety stage"),
    });
  });

  test("refuses a supplied operation identity that is not the Application's", async () => {
    await expect(
      inspect(application(), "00000000-0000-4000-8000-000000000000"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
