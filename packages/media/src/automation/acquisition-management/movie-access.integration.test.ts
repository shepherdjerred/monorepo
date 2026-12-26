import { expect, test } from "vitest";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { automationTestHarness } from "#testing/automation.ts";

const { database, context, fixture } = automationTestHarness();

test("a movie found while nobody is using Media renews its requester's access and downloads", async () => {
  const f = await fixture();
  const { userId } = await database().mediaRequest.findFirstOrThrow({
    where: { mediaId: f.input.mediaId },
  });
  await database().plexIdentityMapping.update({
    where: { userId },
    data: { verifiedAt: new Date(Date.now() - 3_600_000) },
  });
  const renewed: string[] = [];
  const activities = createAcquisitionActivities({
    ...context(),
    async refreshRequesterAccess(sponsors) {
      for (const { actorId } of sponsors) {
        renewed.push(actorId);
        await database().plexIdentityMapping.update({
          where: { userId: actorId },
          data: { verifiedAt: new Date() },
        });
      }
    },
  });

  expect(await activities.reconcileMediaIntent(f.input)).toMatchObject({
    status: "acquire",
  });
  expect(renewed).toEqual([userId]);
});
