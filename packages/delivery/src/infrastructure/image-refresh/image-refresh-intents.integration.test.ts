import { expect, test, vi } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import {
  bindImageRefreshJob,
  cancelUnboundImageRefresh,
  createImageRefreshIntent,
} from "./image-refresh-intents.ts";
import { StaleImageRefreshSource } from "./image-refresh-verifier.ts";

const context = useDeliveryFixture();
const input = {
  requestId: "refresh-1",
  serviceId: "delivery",
  sourceRevision: "a".repeat(40),
  sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
};
const receipt = {
  namespace: "delivery-image-refresh-jobs",
  name: "job-1",
  uid: "uid-1",
  specFingerprint: "fingerprint",
  requestId: input.requestId,
};
const freeze = async () => ({
  sourcePipelineNumber: 1,
  runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
  catalogV2: false,
  originalArtifacts: [],
  targets: ["delivery"],
});

test("a stale source is rejected before creating an intent", async () => {
  const db = context.cluster.database;
  await expect(
    createImageRefreshIntent(
      db,
      input,
      "scheduler",
      async () => {
        throw new StaleImageRefreshSource();
      },
      freeze,
    ),
  ).rejects.toMatchObject({ code: "SOURCE_SUPERSEDED" });
  expect(await db.imageRefreshIntent.count()).toBe(0);
});

test("cancel fences any later Job binding and frees the single-active slot", async () => {
  const db = context.cluster.database;
  await createImageRefreshIntent(
    db,
    input,
    "scheduler",
    () => Promise.resolve(),
    freeze,
  );
  await expect(
    cancelUnboundImageRefresh(db, input.requestId, "other"),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const canceled = await cancelUnboundImageRefresh(
    db,
    input.requestId,
    "scheduler",
  );
  expect(canceled.state).toBe("canceled");
  await expect(
    bindImageRefreshJob(db, input.requestId, receipt, "scheduler", () =>
      Promise.resolve(),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const next = await createImageRefreshIntent(
    db,
    { ...input, requestId: "refresh-next" },
    "scheduler",
    () => Promise.resolve(),
    freeze,
  );
  expect(next.state).toBe("requested");
});

test("cancellation fences a bind already awaiting independent verification", async () => {
  const db = context.cluster.database;
  await createImageRefreshIntent(
    db,
    input,
    "scheduler",
    () => Promise.resolve(),
    freeze,
  );
  const entered = Promise.withResolvers<undefined>();
  const proceed = Promise.withResolvers<undefined>();
  const binding = bindImageRefreshJob(
    db,
    input.requestId,
    receipt,
    "scheduler",
    async () => {
      entered.resolve(undefined);
      await proceed.promise;
    },
  );
  await entered.promise;
  const canceled = await cancelUnboundImageRefresh(
    db,
    input.requestId,
    "scheduler",
  );
  expect(canceled.state).toBe("canceled");
  proceed.resolve(undefined);
  await expect(binding).rejects.toMatchObject({ code: "CONFLICT" });
  const stored = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: input.requestId },
  });
  expect(stored).toMatchObject({
    state: "canceled",
    jobUid: null,
    attestedPodUid: null,
  });
});

test("a completed bind wins over concurrent cancellation and retains ownership", async () => {
  const db = context.cluster.database;
  await createImageRefreshIntent(
    db,
    input,
    "scheduler",
    () => Promise.resolve(),
    freeze,
  );
  const bound = await bindImageRefreshJob(
    db,
    input.requestId,
    receipt,
    "scheduler",
    () => Promise.resolve(),
  );
  expect(bound.state).toBe("bound");
  await expect(
    cancelUnboundImageRefresh(db, input.requestId, "scheduler"),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const stored = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: input.requestId },
  });
  expect(stored).toMatchObject({ state: "bound", jobUid: receipt.uid });
});

test("idempotent replay and concurrent different requests preserve one active intent", async () => {
  const db = context.cluster.database;
  const verify = vi.fn(() => Promise.resolve());
  const [first, second] = await Promise.allSettled([
    createImageRefreshIntent(db, input, "scheduler", verify, freeze),
    createImageRefreshIntent(
      db,
      { ...input, requestId: "refresh-2" },
      "scheduler",
      verify,
      freeze,
    ),
  ]);
  expect([first.status, second.status].sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  const stored = await db.imageRefreshIntent.findMany();
  expect(stored).toHaveLength(1);
  const replay = await createImageRefreshIntent(
    db,
    { ...input, requestId: stored[0]!.id },
    "scheduler",
    verify,
    freeze,
  );
  expect(replay.id).toBe(stored[0]!.id);
  await expect(
    createImageRefreshIntent(
      db,
      { ...input, requestId: stored[0]!.id, sourceRevision: "b".repeat(40) },
      "scheduler",
      verify,
      freeze,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

test("Job bind requires owner and independent verification and cannot change incarnation", async () => {
  const db = context.cluster.database;
  await createImageRefreshIntent(
    db,
    input,
    "scheduler",
    () => Promise.resolve(),
    freeze,
  );
  const verify = vi.fn(() => Promise.resolve());
  await expect(
    bindImageRefreshJob(db, input.requestId, receipt, "other", verify),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    bindImageRefreshJob(
      db,
      input.requestId,
      { ...receipt, requestId: "other" },
      "scheduler",
      verify,
    ),
  ).rejects.toMatchObject({ code: "INVALID" });
  await expect(
    bindImageRefreshJob(db, input.requestId, receipt, "scheduler", async () => {
      throw new Error("native verification failed");
    }),
  ).rejects.toThrow("native verification failed");
  const requested = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: input.requestId },
  });
  expect(requested.state).toBe("requested");
  const bound = await bindImageRefreshJob(
    db,
    input.requestId,
    receipt,
    "scheduler",
    verify,
  );
  expect(bound.state).toBe("bound");
  const rebound = await bindImageRefreshJob(
    db,
    input.requestId,
    receipt,
    "scheduler",
    verify,
  );
  expect(rebound.jobUid).toBe(receipt.uid);
  await expect(
    bindImageRefreshJob(
      db,
      input.requestId,
      { ...receipt, uid: "replacement" },
      "scheduler",
      verify,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
