import { expect, test } from "vitest";
import {
  SCOUT_SUPPORT_INBOX_EPOCH,
  SCOUT_SUPPORT_INBOX_EPOCH_KEY,
  SCOUT_SUPPORT_INBOX_EPOCH_POINTER,
} from "@shepherdjerred/ops-model/static-release-targets.ts";
import { PipelineRevisionSchema } from "#shared/contract.ts";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { testOperator } from "#testing/seed.ts";
import { workerFixture } from "#testing/worker-fixture.ts";

const context = useDeliveryFixture();
const scoutRecipe = PipelineRevisionSchema.pick({ definition: true }).parse(
  await Bun.file(
    new URL(
      "../../../registrations/v2/scout-for-lol/beta/recipe.json",
      import.meta.url,
    ),
  ).json(),
).definition;

test("a deployment override cannot admit an old Scout image after the inbox epoch", async () => {
  const fixture = await workerFixture(context.delivery, "scout-beta");
  const { version } = await fixture.publishRelease(1);
  if (scoutRecipe.kind !== "kubernetes-application")
    throw new Error("Expected the Scout beta application recipe");
  const recipe = {
    ...scoutRecipe,
    steps: scoutRecipe.steps.map((step) =>
      step.kind === "static-site"
        ? {
            ...step,
            policy: {
              ...step.policy,
              archiveComponent: "archive:scout-frontend-beta-support-inbox-v1",
            },
          }
        : step,
    ),
  };
  const db = context.cluster.database;
  await db.service.update({
    where: { id: "scout-for-lol" },
    data: { lineage: "e".repeat(64) },
  });
  await db.pipeline.create({
    data: { id: "scout/inbox-epoch", definition: recipe },
  });
  await db.configuration.create({
    data: {
      id: "scout/inbox-epoch",
      content: { [SCOUT_SUPPORT_INBOX_EPOCH_KEY]: SCOUT_SUPPORT_INBOX_EPOCH },
      forwardOnly: [SCOUT_SUPPORT_INBOX_EPOCH_POINTER],
    },
  });
  const environment = await db.environment.update({
    where: { id: fixture.environmentId },
    data: {
      pipelineRevisionId: "scout/inbox-epoch",
      declaredConfigurationId: "scout/inbox-epoch",
    },
  });
  const requestId = "scout/old-image-override";
  await expect(
    context.delivery.createDeployment(
      {
        requestId,
        environmentId: environment.id,
        versionSetRevisionId: version.id,
        expectedGeneration: environment.generation,
        kind: "deploy",
        override: true,
      },
      testOperator,
    ),
  ).rejects.toThrow("exact selected backend image digest");
  await expect(
    db.deployment.findUnique({ where: { requestId } }),
  ).resolves.toBeNull();
});
