import { expect, test } from "vitest";
import { defaultScope } from "#shared/editions/scope.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "./acquisition.ts";
import { queueOperation, serializable } from "./store.ts";

const { database, context, fixture } = automationTestHarness();

async function reconcile(
  mediaId: string,
  target: {
    availability: "available" | "wanted";
    selection?: { releaseId: string };
  },
) {
  const { generation } = await database().mediaIntent.update({
    where: { mediaId_edition: defaultScope(mediaId) },
    data: { availability: target.availability, profileId: null },
  });
  const operationId = await serializable(database(), (tx) =>
    queueOperation(tx, {
      key: crypto.randomUUID(),
      kind: "reconcile_media",
      targetId: mediaId,
      payload: { mediaId, generation, ...target.selection },
    }),
  );
  return createAcquisitionActivities(context()).reconcileMediaIntent({
    operationId,
    mediaId,
    generation,
  });
}

test("a file from elsewhere without a quality profile needs nobody's attention", async () => {
  const f = await fixture();
  expect(
    await reconcile(f.media.id, { availability: "available" }),
  ).toMatchObject({ status: "available", reason: "no_quality_profile" });
});

test("a wanted title or a chosen release still asks for a quality profile", async () => {
  const f = await fixture();
  const blocked = { status: "blocked", reason: "quality_profile_required" };
  expect(await reconcile(f.media.id, { availability: "wanted" })).toMatchObject(
    blocked,
  );
  expect(
    await reconcile(f.media.id, {
      availability: "available",
      selection: { releaseId: f.release.id },
    }),
  ).toMatchObject(blocked);
});
