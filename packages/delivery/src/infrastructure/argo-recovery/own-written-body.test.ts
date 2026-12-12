import { describe, expect, test } from "vitest";
import rawApplication from "./fixtures/errors-prod-4f74d8cb-application.json" with { type: "json" };
import rawDetail from "./fixtures/errors-prod-4f74d8cb-detail.json" with { type: "json" };
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import {
  DeploymentDetailSchema,
  PipelineRevisionSchema,
} from "#shared/contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";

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

const stormRepository = "docker.io/shepherdjerred/the-storm-server";
const minecraftPipeline = PipelineRevisionSchema.omit({
  createdAt: true,
}).parse(
  await Bun.file(
    new URL(
      "../../../registrations/v2/minecraft/tsmc/recipe.json",
      import.meta.url,
    ),
  ).json(),
);

function minecraftRecoveryFixture(liveRepository: string) {
  const input = detail();
  const accepted = input.previousAcceptedVersionSet;
  const chart = accepted?.components["chart:errors"];
  const image = accepted?.components["image:errors"];
  const { definition } = minecraftPipeline;
  if (
    accepted === null ||
    chart === undefined ||
    image === undefined ||
    definition.kind !== "compound"
  )
    throw new Error(
      "Expected accepted artifacts and compound Minecraft recipe",
    );

  const environmentId = "minecraft/tsmc";
  const baseImage = { ...image, uri: "docker.io/itzg/minecraft-server" };
  const stormImage = { ...image, uri: stormRepository };
  accepted.components = {
    "chart:minecraft-tsmc-companion": chart,
    "chart:minecraft": chart,
    "image:minecraft-server": baseImage,
    "image:the-storm-server": stormImage,
  };
  input.environment.id = environmentId;
  input.pipeline = { ...input.pipeline, ...minecraftPipeline };
  input.previousAcceptedPipeline = input.pipeline;
  input.previousAcceptedConfiguration = {
    id: "minecraft-test-config",
    content: {},
    forwardOnly: [],
  };
  input.stages = input.stages.map((stage) => ({
    ...stage,
    key: "sub1-step-apply-safety",
  }));

  const apps = definition.subRecipes.map(({ definition: recipe }) => {
    if (recipe.kind !== "kubernetes-application")
      throw new Error("Expected a Minecraft Application recipe");
    const { name, project, destination } = recipe.application;
    const server = name === "minecraft-tsmc";
    const source = {
      ...recipe.application.source,
      targetRevision: chart.version,
      ...(server
        ? {
            helm: {
              parameters: [
                { name: "image.repository", value: liveRepository },
                {
                  name: "image.tag",
                  value: `${stormImage.version}@${stormImage.digest}`,
                },
                {
                  name: "initContainers[0].image",
                  value: `${baseImage.uri}@${baseImage.digest}`,
                },
              ].map((parameter) => ({ ...parameter, forceString: true })),
            },
          }
        : {}),
    };
    const observed = application();
    return {
      metadata: {
        name,
        resourceVersion: observed.metadata.resourceVersion,
        annotations: {
          "delivery.shepherdjerred.com/environment": environmentId,
        },
      },
      spec: {
        project,
        destination,
        source,
        syncPolicy: { automated: { enabled: true, prune: false } },
      },
      status: {
        operationState: observed.status.operationState,
        history: [{ id: 1, source }],
      },
    };
  });
  return createRecoveryInspector({
    readApplication: async (name) =>
      apps.find((app) => app.metadata.name === name) ?? null,
  })(input, { reason });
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
});

describe("self-heal of the previous selection", () => {
  test("refuses self-heal of a history entry that is not the accepted selection", async () => {
    const other = `docker.io/shepherdjerred/errors@sha256:${"0".repeat(64)}`;
    const app = application((value) => {
      setImage(value.spec.source, other);
      const latest = value.status.history.find((entry) => entry.id === 51);
      if (latest === undefined) throw new Error("Expected history 51");
      setImage(latest.source, other);
      setImage(value.status.operationState.syncResult.source, other);
      value.spec.syncPolicy.automated.enabled = true;
    });
    const input = detail();
    input.previousAcceptedPipeline = input.pipeline;
    await expect(inspect(app, undefined, input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  test("allows self-heal only when the prior recipe renders the exact accepted source", async () => {
    const app = application((value) => {
      setImage(value.spec.source, acceptedImage);
      value.spec.syncPolicy.automated.enabled = true;
    });
    const input = detail();
    input.previousAcceptedPipeline = input.pipeline;
    expect(await inspect(app, undefined, input)).toHaveLength(1);
    input.previousAcceptedPipeline = null;
    await expect(inspect(app, undefined, input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  test("allows the accepted Application from a compound recipe", async () => {
    const app = application((value) => {
      setImage(value.spec.source, acceptedImage);
      value.spec.syncPolicy.automated.enabled = true;
    });
    const input = detail();
    const prior = input.pipeline.definition;
    if (prior.kind !== "kubernetes-application")
      throw new Error("Expected Application");
    const compound = RecipeDefinitionSchema.parse({
      kind: "compound",
      subRecipes: [
        { instance: "application:errors", definition: prior },
        {
          instance: "channel:npm/example",
          definition: {
            kind: "channel",
            store: "npm",
            name: "example",
            pointer: "latest",
            forwardOnly: false,
            artifactComponent: "archive:example",
          },
        },
      ],
    });
    input.previousAcceptedPipeline = {
      ...input.pipeline,
      definition: compound,
    };
    expect(await inspect(app, undefined, input)).toHaveLength(1);
  });

  test("settles both Minecraft Applications with the accepted runtime image repository", async () => {
    const evidence = await minecraftRecoveryFixture(stormRepository);
    expect(evidence.map((entry) => entry.summary)).toEqual([
      expect.stringContaining("minecraft-tsmc-companion, resourceVersion"),
      expect.stringContaining("minecraft-tsmc, resourceVersion"),
    ]);
  });

  test("refuses Minecraft self-heal of a different runtime image repository, even in history", async () => {
    await expect(
      minecraftRecoveryFixture("docker.io/example/the-storm-server"),
    ).rejects.toThrow(
      "Application minecraft-tsmc can self-heal a source not proven to be its previously accepted selection",
    );
  });

  test("uses the previously accepted recipe when the failed recipe changed", async () => {
    const app = application((value) => {
      setImage(value.spec.source, acceptedImage);
      value.spec.syncPolicy.automated.enabled = true;
    });
    const input = detail();
    input.previousAcceptedPipeline = structuredClone(input.pipeline);
    const current = input.pipeline.definition;
    if (current.kind !== "kubernetes-application")
      throw new Error("Expected Application");
    current.application.destination.namespace = "other";
    expect(await inspect(app, undefined, input)).toHaveLength(1);
  });

  test("rejects self-heal when the accepted configuration renders different values", async () => {
    const app = application((value) => {
      setImage(value.spec.source, acceptedImage);
      value.spec.syncPolicy.automated.enabled = true;
    });
    const input = detail();
    input.previousAcceptedPipeline = input.pipeline;
    if (input.previousAcceptedConfiguration === null)
      throw new Error("Expected configuration");
    input.previousAcceptedConfiguration.content = { example: "different" };
    await expect(inspect(app, undefined, input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  test("allows disabled automation without an accepted recipe", async () => {
    const app = application((value) => {
      setImage(value.spec.source, acceptedImage);
      value.spec.syncPolicy.automated.enabled = false;
    });
    expect(await inspect(app)).toHaveLength(1);
  });

  test.each([
    [
      "unaccepted destination",
      (app: Application) => {
        app.spec.destination.namespace = "other";
      },
    ],
    [
      "automatic pruning",
      (app: Application) => {
        Object.assign(app.spec.syncPolicy.automated, { prune: true });
      },
    ],
    [
      "unknown enablement",
      (app: Application) => {
        Reflect.deleteProperty(app.spec.syncPolicy.automated, "enabled");
        setImage(app.spec.source, "other");
        const latest = app.status.history.find((entry) => entry.id === 51);
        if (latest === undefined) throw new Error("Expected history 51");
        setImage(latest.source, "other");
      },
    ],
  ])("refuses self-heal with %s", async (_name, edit) => {
    const app = application((value) => {
      setImage(value.spec.source, acceptedImage);
      value.spec.syncPolicy.automated.enabled = true;
      edit(value);
    });
    const input = detail();
    input.previousAcceptedPipeline = input.pipeline;
    await expect(inspect(app, undefined, input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});

describe("never-synced reader rejects unproven written bodies", () => {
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
