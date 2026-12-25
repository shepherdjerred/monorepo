import { describe, expect, test } from "vitest";
import { z } from "zod";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { testExecutor } from "#testing/seed.ts";
import {
  arcadeCompoundRecipe,
  arcadePipeline,
  arcadeRegistration,
  publishCiRunner,
  requestOnProd,
  selectArcadeModelRecipe,
} from "#testing/model-fixture.ts";
import { createApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import {
  DeploymentDetailSchema,
  type DeploymentDetail,
} from "#shared/contract.ts";
import { PipelineDefinitionSchema } from "#shared/pipeline-contract.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";
import { recipeFromPipeline } from "#shared/model/recipe-adapter.ts";

const context = useDeliveryFixture({ registration: arcadeRegistration });

/** A live model registration's frozen recipe. */
async function modelled(registration: string) {
  const file = Bun.file(
    new URL(
      `../../../registrations/v2/${registration}/recipe.json`,
      import.meta.url,
    ),
  );
  const stored = z.object({ definition: RecipeDefinitionSchema });
  return stored.parse(await file.json()).definition;
}

async function registered(file: string) {
  return recipeFromPipeline(
    PipelineDefinitionSchema.parse(
      await Bun.file(
        new URL(`../../../registrations/${file}`, import.meta.url),
      ).json(),
    ),
  );
}

/** An arcade/prod model deployment whose sync was left ambiguous. */
async function stoppedDeployment() {
  await publishCiRunner(context.delivery);
  await selectArcadeModelRecipe(context.cluster.database, "arcade/prod");
  const deployment = await requestOnProd(context, "deploy");
  await context.delivery.claim(deployment.id, testExecutor);
  await context.delivery.stage(
    deployment.id,
    {
      key: "step-apply-safety",
      status: "running",
      operationId: crypto.randomUUID(),
      message: "Writing the Application body",
      evidence: [],
    },
    testExecutor,
  );
  await context.delivery.finish(
    deployment.id,
    {
      status: "failed",
      message: "External operation may still be active",
      recoveryRequired: true,
      evidence: [],
    },
    testExecutor,
  );
  return deployment.id;
}

function application(
  name = "arcade",
  overrides: { phase?: string; operation?: object; job?: string } = {},
) {
  return {
    metadata: {
      name,
      resourceVersion: "7",
      annotations: { "delivery.shepherdjerred.com/environment": "arcade/prod" },
    },
    ...(overrides.operation === undefined
      ? {}
      : { operation: overrides.operation }),
    status: {
      operationState: {
        phase: overrides.phase ?? "Succeeded",
        finishedAt: "2026-11-07T00:00:00.000Z",
      },
      resources:
        overrides.job === undefined
          ? []
          : [{ kind: "Job", health: { status: overrides.job } }],
    },
  };
}

const quietInspector = createRecoveryInspector({
  readApplication: async (name) => application(name),
});
const later = () => new Date(Date.now() + 11 * 60_000);
async function held(id: string) {
  const row = await context.cluster.database.deployment.findUniqueOrThrow({
    where: { id },
  });
  return row.recoveryRequired;
}

describe("releasing a quiet deployment (D5)", () => {
  test("it ends failed and holds nothing, only once it has been stopped a while", async () => {
    const id = await stoppedDeployment();
    expect(
      await context.delivery.settleAutomaticRecovery(quietInspector),
    ).toEqual([]);
    expect(await held(id)).toBe(true);
    expect(
      await context.delivery.settleAutomaticRecovery(quietInspector, later()),
    ).toEqual([id]);
    const detail = await context.delivery.detail(id);
    expect(detail.deployment).toMatchObject({
      status: "failed",
      recoveryRequired: false,
    });
    expect(detail.environment).toMatchObject({
      activeDeploymentId: null,
      acceptedDeploymentId: null,
    });
    expect(await context.cluster.database.targetLock.count()).toBe(0);
  });

  test("a pending argo intent the exact proof refuses is closed by the release", async () => {
    const id = await stoppedDeployment();
    await context.delivery.reconcile([], testExecutor);
    expect(
      await context.delivery.settleAutomaticRecovery(quietInspector, later()),
    ).toEqual([id]);
    expect(
      await context.cluster.database.recoveryIntent.findMany({
        select: { status: true },
      }),
    ).toEqual([{ status: "succeeded" }]);
  });

  test("the flag off keeps the deployment held", async () => {
    const id = await stoppedDeployment();
    context.delivery.policy = {
      ...context.delivery.policy,
      selfHealEnabled: () => Promise.resolve(false),
    };
    expect(
      await context.delivery.settleAutomaticRecovery(quietInspector, later()),
    ).toEqual([]);
    expect(await held(id)).toBe(true);
  });

  test("a read that fails keeps the deployment held", async () => {
    const id = await stoppedDeployment();
    const inspector = createRecoveryInspector({
      readApplication: createApplicationReader(async () => {
        throw Object.assign(new Error("connect"), { code: "ECONNREFUSED" });
      }),
    });
    expect(
      await context.delivery.settleAutomaticRecovery(inspector, later()),
    ).toEqual([]);
    expect(await held(id)).toBe(true);
  });

  test("a pending intent with its own reader is left to it", async () => {
    const id = await stoppedDeployment();
    await context.delivery.reconcile([], testExecutor);
    await context.cluster.database.recoveryIntent.updateMany({
      data: { kind: "worker" },
    });
    expect(
      await context.delivery.settleAutomaticRecovery(quietInspector, later()),
    ).toEqual([]);
    expect(await held(id)).toBe(true);
  });

  test("nothing is released while another deployment owns the environment", async () => {
    const id = await stoppedDeployment();
    const db = context.cluster.database;
    const other = { id: "deployment/other" };
    await db.$executeRaw`
      INSERT INTO "Deployment"
      SELECT (jsonb_populate_record(
        d, '{"id": "deployment/other", "requestId": "other"}'::jsonb
      )).*
      FROM "Deployment" d WHERE d."id" = ${id}`;
    await db.environment.update({
      where: { id: "arcade/prod" },
      data: { activeDeploymentId: other.id },
    });
    await db.targetLock.updateMany({ data: { deploymentId: other.id } });
    expect(
      await context.delivery.settleAutomaticRecovery(quietInspector, later()),
    ).toEqual([]);
    expect(await held(id)).toBe(true);
    expect(
      await db.targetLock.count({ where: { deploymentId: other.id } }),
    ).toBe(1);
  });
});

/** The stopped deployment's record with another recipe or deployment kind. */
async function stoppedDetail() {
  return await context.delivery.detail(await stoppedDeployment());
}

function withRecipe(
  detail: DeploymentDetail,
  definition: unknown,
  kind?: DeploymentDetail["deployment"]["kind"],
): DeploymentDetail {
  return DeploymentDetailSchema.parse({
    ...detail,
    pipeline: { ...detail.pipeline, definition },
    deployment: {
      ...detail.deployment,
      kind: kind ?? detail.deployment.kind,
    },
  });
}

const prove = (
  detail: DeploymentDetail,
  read: (name: string) => Promise<unknown> = async (name) => application(name),
) =>
  createRecoveryInspector({ readApplication: read })(detail, {
    reason: "Quiet proof",
    quiescent: true,
  });

const tofu = (stack: string) =>
  recipeFromPipeline(
    PipelineDefinitionSchema.parse({
      kind: "tofu",
      stack,
      runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"e".repeat(64)}`,
    }),
  );

const reversible = {
  "an Argo application": async () => recipeFromPipeline(arcadePipeline),
  "a worker rollout and site": async () =>
    await registered("specialized/scout-prod/pipeline.json"),
  "a compound of applications": async () => arcadeCompoundRecipe(),
  "a static site": async () => await modelled("wiki-sjer-red/prod"),
  "a channel": async () => ({
    kind: "channel" as const,
    store: "npm" as const,
    name: "arcade",
    pointer: "latest",
    forwardOnly: false,
    artifactComponent: "archive:arcade",
  }),
};

describe("the quiet proof", () => {
  test.each(Object.entries(reversible))("accepts %s", async (_name, recipe) => {
    const evidence = await prove(
      withRecipe(await stoppedDetail(), await recipe()),
    );
    expect(evidence.map((entry) => entry.kind)).toContain("reconciliation");
  });

  test.each([
    ["a running operation", { phase: "Running" }],
    ["a terminating operation", { phase: "Terminating" }],
    ["a requested operation", { operation: { sync: {} } }],
    ["a running Job", { job: "Progressing" }],
  ])("holds every Application recipe with %s", async (_name, state) => {
    const stopped = await stoppedDetail();
    for (const recipe of [
      recipeFromPipeline(arcadePipeline),
      await registered("specialized/scout-prod/pipeline.json"),
      arcadeCompoundRecipe(),
    ])
      await expect(
        prove(withRecipe(stopped, recipe), async (name) =>
          application(name, state),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  test.each([
    ["a Minecraft upgrade", "specialized/minecraft-tsmc/pipeline.json"],
    ["a Forum migration", "specialized/storm-forum/pipeline.json"],
  ])("never accepts %s", async (_name, file) => {
    await expect(
      prove(withRecipe(await stoppedDetail(), await registered(file))),
    ).rejects.toMatchObject({ code: "INVALID" });
  });

  test.each([
    "delivery-control-plane/prod",
    "cluster-nodes/torvalds",
    "cluster-admission/prod",
    "delivery-data/prod",
  ])("never accepts %s", async (registration) => {
    await expect(
      prove(withRecipe(await stoppedDetail(), await modelled(registration))),
    ).rejects.toMatchObject({ code: "INVALID" });
  });

  test("never accepts operator-run, tofu or pre-cutover recipes", async () => {
    const stopped = await stoppedDetail();
    for (const recipe of [tofu("argocd"), tofu("github"), arcadePipeline])
      await expect(prove(withRecipe(stopped, recipe))).rejects.toMatchObject({
        code: "INVALID",
      });
  });

  test.each([
    "retire-host",
    "upgrade-control-plane",
    "adopt-worker",
    "operator-run",
  ] as const)("never accepts a %s deployment", async (kind) => {
    await expect(
      prove(
        withRecipe(
          await stoppedDetail(),
          recipeFromPipeline(arcadePipeline),
          kind,
        ),
      ),
    ).rejects.toMatchObject({ code: "INVALID" });
  });
});
