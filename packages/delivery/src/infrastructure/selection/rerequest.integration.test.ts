import { beforeEach, describe, expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { testExecutor } from "#testing/seed.ts";
import {
  arcadeRegistration,
  publishCiRunner,
  selectArcadeModelRecipe,
} from "#testing/model-fixture.ts";
import { PipelineDefinitionSchema } from "#shared/pipeline-contract.ts";
import { recipeFromPipeline } from "#shared/model/recipe-adapter.ts";

const tofu = recipeFromPipeline(
  PipelineDefinitionSchema.parse({
    kind: "tofu",
    stack: "cloudflare",
    runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"e".repeat(64)}`,
  }),
);
const context = useDeliveryFixture({ registration: arcadeRegistration });

beforeEach(async () => {
  await publishCiRunner(context.delivery);
  await selectArcadeModelRecipe(context.cluster.database, "arcade/prod");
});

/** The deployments one dispatch tick requests automatically. */
async function tick() {
  const reconciled = await context.delivery.reconcile(
    ["arcade/prod"],
    testExecutor,
  );
  return reconciled.deployments;
}

/** The tick's one request, ended with `status` and holding nothing. */
async function ends(status: "failed" | "canceled") {
  const [id, ...others] = await tick();
  if (id === undefined || others.length > 0)
    throw new Error("Expected exactly one automatic request");
  await context.delivery.claim(id, testExecutor);
  await context.delivery.finish(
    id,
    { status, message: status, evidence: [], recoveryRequired: false },
    testExecutor,
  );
  return id;
}

describe("requesting a failed release once more (D2)", () => {
  test("once, under a new request id, and never after a second failure", async () => {
    const first = await ends("failed");
    const second = await ends("failed");
    const rows = await context.cluster.database.deployment.findMany({
      where: { id: { in: [first, second] } },
    });
    expect(new Set(rows.map((row) => row.requestId)).size).toBe(2);
    expect(new Set(rows.map((row) => row.versionSetRevisionId)).size).toBe(1);
    expect(await tick()).toEqual([]);
    expect(await tick()).toEqual([]);
  });

  test("never after a cancellation", async () => {
    await ends("canceled");
    expect(await tick()).toEqual([]);
  });

  test("not while delivery-self-heal-enabled is off", async () => {
    await ends("failed");
    const { policy } = context.delivery;
    context.delivery.policy = {
      ...policy,
      selfHealEnabled: () => Promise.resolve(false),
    };
    try {
      expect(await tick()).toEqual([]);
    } finally {
      context.delivery.policy = policy;
    }
  });

  test("never an OpenTofu release", async () => {
    const id = await ends("failed");
    const { database } = context.cluster;
    await database.pipeline.create({
      data: { id: "arcade/tofu-1", definition: tofu },
    });
    await database.deployment.update({
      where: { id },
      data: { pipelineRevisionId: "arcade/tofu-1" },
    });
    expect(await tick()).toEqual([]);
  });
});
