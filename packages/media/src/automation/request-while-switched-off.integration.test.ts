import { expect, test } from "vitest";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "./acquisition.ts";
import { createCoverageActivities } from "./reconciliation/coverage.ts";
import { queueOperation, serializable } from "./store.ts";

const { database, context, fixture } = automationTestHarness();

function application() {
  return new PrismaMediaApplication(database(), {
    keepDays: 30,
    serverMachineId: "fixture-server",
    visibilitySections: { movie: "1", series: "2" },
  });
}

function intentOf(mediaId: string) {
  return database().mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: defaultScope(mediaId) },
  });
}

async function reconcile(
  mediaId: string,
  releaseId: string,
  downloadsEnabled: boolean,
) {
  const { generation } = await intentOf(mediaId);
  const operationId = await serializable(database(), (tx) =>
    queueOperation(tx, {
      key: crypto.randomUUID(),
      kind: "acquire_release",
      targetId: mediaId,
      payload: { mediaId, generation, releaseId },
    }),
  );
  const network = context();
  network.gates.acquisition = () => Promise.resolve(downloadsEnabled);
  return createAcquisitionActivities(network).reconcileMediaIntent({
    operationId,
    mediaId,
    generation,
  });
}

test("a movie requested while downloads are switched off is acquired once they are on", async () => {
  const f = await fixture();
  await application().createRequest(f.user, crypto.randomUUID(), {
    mediaId: f.media.id,
    subtitleLanguages: [],
    includeSpecials: false,
  });

  expect(await reconcile(f.media.id, f.release.id, false)).toEqual({
    status: "waiting",
    attemptId: null,
    reason: "acquisition_disabled",
  });
  expect(await database().acquisitionAttempt.count()).toBe(0);

  expect(await reconcile(f.media.id, f.release.id, true)).toMatchObject({
    status: "acquire",
    attemptId: expect.any(String),
  });
});

test("a series request also follows the episodes that arrive after it", async () => {
  const f = await fixture("456", { kind: "episode" });
  if (f.series === null) throw new Error("Episode fixture omitted its series");
  await application().createRequest(f.user, crypto.randomUUID(), {
    mediaId: f.series.id,
    subtitleLanguages: [],
    includeSpecials: false,
  });
  const next = await database().mediaItem.create({
    data: {
      kind: "episode",
      title: "Next episode",
      parentId: f.series.id,
      seasonNumber: 1,
      episodeNumber: 2,
    },
  });
  const request = await database().mediaRequest.findUniqueOrThrow({
    where: {
      userId_mediaId_edition: {
        userId: f.user.id,
        ...defaultScope(f.series.id),
      },
    },
  });
  await createCoverageActivities({ db: database() }).expandMediaRequest({
    requestId: request.id,
    requestVersion: request.version,
    operationId: crypto.randomUUID(),
    cursor: null,
  });

  expect(await intentOf(next.id)).toMatchObject({
    desiredPresence: true,
    monitoring: true,
  });
});
