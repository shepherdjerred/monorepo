import { beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { automationTestHarness } from "#testing/automation.ts";
import { canonicalFixture } from "#integrations/legacy-observer/canonical-fixture.ts";
import { legacyObserver } from "#integrations/legacy-observer/runtime.ts";
import { MEDIA_APPLICATION_PATH } from "#integrations/legacy-observer/wire.ts";
import { networkFixture } from "#migration/handoff-network/test-fixture.ts";
import { refreshManagedStorage } from "./managed-storage.ts";
import { setManagedRuntime } from "./parallel-runtime.ts";
import { runtimeAuthority } from "./authority.ts";

const { database, cipher } = automationTestHarness();
const workerImage = (digit: string) =>
  `docker.io/shepherdjerred/temporal-worker@sha256:${digit.repeat(64)}`;

beforeEach(async () => {
  const db = database();
  await db.$executeRaw`TRUNCATE TABLE "ApplicationEvent", "MediaHandoffReceipt" CASCADE`;
  await db.mediaStorageAuthority.deleteMany();
  await db.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: {
      mode: "observe",
      ownershipConfirmed: false,
      version: 0,
      recoveryEpoch: 0,
    },
  });
});

function applicationFixture() {
  const image = workerImage("b");
  const revision = "2.0.0-42";
  const source = {
    targetRevision: revision,
    chart: "media",
    repoURL: "https://charts.tailnet-1a49.ts.net",
    helm: {
      parameters: [
        {
          name: "delivery.dependencies.temporal-worker",
          value: image,
          forceString: true,
        },
      ],
    },
  };
  const request = {
    name: "ci.sjer.red/request-id",
    value: crypto.randomUUID(),
  };
  const state = {
    phase: "Running",
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    operation: {
      info: [
        request,
        { name: "ci.sjer.red/operation-id", value: crypto.randomUUID() },
        { name: "ci.sjer.red/revision", value: revision },
      ],
      sync: { revision },
    },
    syncResult: {
      source: structuredClone(source),
      revision,
      resources: [
        {
          name: "media-media-files",
          kind: "Deployment",
          group: "apps",
          namespace: "media",
          status: "Synced",
          images: [image],
        },
      ],
    },
  };
  const application = {
    kind: "Application",
    metadata: {
      name: "media",
      namespace: "argocd",
      uid: crypto.randomUUID(),
      annotations: {
        "delivery.shepherdjerred.com/environment": "streambot/prod",
      },
    },
    spec: { project: "workloads", destination: { namespace: "media" }, source },
    status: {
      sync: { revision, status: "Synced" },
      health: { status: "Healthy" },
      operationState: state,
    },
  };
  return { application, request, state, image };
}

async function replacementFixture(progressing = false) {
  const db = database();
  const owner = await db.mediaUser.create({
    data: {
      role: "owner",
      displayName: "Owner",
      plexAccountId: crypto.randomUUID(),
    },
  });
  const k = canonicalFixture();
  const release = applicationFixture();
  const observer = legacyObserver(
    (path, signal) =>
      path === MEDIA_APPLICATION_PATH
        ? Promise.resolve(release.application)
        : k.request(path, signal),
    () => Date.now(),
  );
  const refresh = () => refreshManagedStorage(db, observer);
  const change = (mode: "observe" | "active", expectedVersion: number) =>
    db.$transaction((tx) =>
      setManagedRuntime(tx, { mode, expectedVersion }, owner.id),
    );
  const runtime = () =>
    db.mediaRuntimeState.findUniqueOrThrow({ where: { id: "singleton" } });
  k.deployment.spec["strategy"] = { type: "Recreate" };
  k.deployment.spec["progressDeadlineSeconds"] = 600;
  const select = (image: string) => {
    const containers = z
      .array(z.looseObject({ name: z.string() }))
      .parse(k.pod.spec["containers"]);
    k.pod.spec["containers"] = containers.map((container) => ({
      ...container,
      image,
    }));
    k.deployment.spec["template"] = { spec: k.pod.spec };
    k.replicaSet.spec["template"] = { spec: k.pod.spec };
  };
  select(workerImage("a"));
  await refresh();
  await change("active", 0);

  // A Recreate update deletes the old Pod before its replacement can be ready.
  k.deployment.metadata.generation = 2;
  k.deployment.status["observedGeneration"] = 2;
  select(release.image);
  k.resources.splice(k.resources.indexOf(k.pod), 1);
  if (progressing) {
    release.state.phase = "Succeeded";
    release.application.status.health.status = "Progressing";
  }
  await refresh();
  expect(await runtime()).toMatchObject({
    mode: "observe",
    ownershipConfirmed: false,
    version: 2,
  });
  expect(
    await db.mediaStorageAuthority.count({
      where: { revokedAt: { not: null } },
    }),
  ).toBe(2);
  expect(
    await db.applicationEvent.count({
      where: { kind: "managed_files_replacement_v1" },
    }),
  ).toBe(1);
  k.pod.metadata.uid = "replacement-pod";
  k.replicaSet.metadata.uid = "replacement-rs";
  k.pod.metadata.ownerReferences = [
    {
      kind: "ReplicaSet",
      uid: k.replicaSet.metadata.uid,
      name: k.replicaSet.metadata.name,
    },
  ];
  const running = { name: "media-files", imageID: release.image, ready: true };
  k.pod.status["containerStatuses"] = [running];
  k.resources.push(k.pod);
  return { db, k, release, running, runtime, change, refresh, owner };
}

test("a successful sync whose Files deployment is still progressing cannot resume before health", async () => {
  const f = await replacementFixture(true);
  await f.refresh();
  expect(await f.runtime()).toMatchObject({ mode: "observe", version: 2 });
  f.release.application.status.health.status = "Healthy";
  await f.refresh();
  expect(await f.runtime()).toMatchObject({ mode: "active", version: 3 });
});

test("a witnessed Recreate gap revokes immediately and resumes once after the selected sync succeeds", async () => {
  const f = await replacementFixture();
  await f.refresh();
  expect(await runtimeAuthority(f.db)).toEqual({ active: false, epoch: 0 });
  f.release.state.phase = "Succeeded";
  await f.refresh();
  await f.refresh();
  expect(await f.runtime()).toMatchObject({
    mode: "active",
    ownershipConfirmed: true,
    version: 3,
  });
  expect(await runtimeAuthority(f.db)).toEqual({ active: true, epoch: 0 });
  expect(
    await f.db.applicationEvent.count({
      where: { kind: "managed_storage_approval_v1" },
    }),
  ).toBe(1);
  expect(
    await f.db.applicationEvent.count({
      where: { kind: "managed_files_replacement_result_v1" },
    }),
  ).toBe(1);
});

test("the original receipt expires at the selected Deployment progress deadline", async () => {
  const f = await replacementFixture();
  f.release.state.phase = "Succeeded";
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601_000);
  try {
    await f.refresh();
    expect(await f.runtime()).toMatchObject({ mode: "observe", version: 2 });
    expect(
      await f.db.mediaStorageAuthority.count({ where: { revokedAt: null } }),
    ).toBe(2);
  } finally {
    clock.mockRestore();
  }
  await f.refresh();
  expect(await runtimeAuthority(f.db)).toMatchObject({ active: false });
});

test.each([
  "owner pause",
  "restricted approver",
  "restore",
  "worker image",
  "mount drift",
  "superseded",
  "wrong application",
  "unaccepted revision",
  "failed",
] as const)("cannot resume a Files replacement after %s", async (scenario) => {
  const f = await replacementFixture();
  f.release.state.phase = "Succeeded";
  const claim = f.k.claims[0];
  if (claim === undefined) throw new Error("Canonical fixture has no claim");
  const prior = { uid: claim.metadata.uid, request: f.release.request.value };
  switch (scenario) {
    case "owner pause":
      await f.change("observe", 2);
      break;
    case "restricted approver":
      await f.db.mediaUser.update({
        where: { id: f.owner.id },
        data: { restricted: true },
      });
      break;
    case "restore":
      await f.db.mediaRuntimeState.update({
        where: { id: "singleton" },
        data: { recoveryEpoch: 1 },
      });
      break;
    case "worker image":
      f.running.imageID = workerImage("c");
      break;
    case "mount drift":
      claim.metadata.uid = "unapproved";
      break;
    case "superseded":
      f.release.request.value = crypto.randomUUID();
      break;
    case "wrong application":
      f.release.application.metadata.name = "other";
      break;
    case "unaccepted revision":
      f.release.state.syncResult.revision = "2.0.0-44";
      break;
    case "failed":
      f.release.state.phase = "Failed";
      break;
  }
  await f.refresh();
  expect(await f.runtime()).toMatchObject({
    mode: "observe",
    ownershipConfirmed: false,
  });
  claim.metadata.uid = prior.uid;
  f.release.request.value = prior.request;
  f.release.application.metadata.name = "media";
  f.release.state.syncResult.revision =
    f.release.application.spec.source.targetRevision;
  f.running.imageID = f.release.image;
  f.release.state.phase = "Succeeded";
  await f.refresh();
  expect(await runtimeAuthority(f.db)).toMatchObject({ active: false });
});

test("a legacy handoff blocks a previously planned parallel restart", async () => {
  const db = database();
  const legacy = await networkFixture(db, cipher);
  const f = await replacementFixture();
  await db.mediaHandoffReceipt.create({
    data: {
      planId: legacy.plan.id,
      actorId: legacy.actor.id,
      planHash: "a".repeat(64),
      recoveryEpoch: 0,
      previousRuntimeVersion: 1,
      runtimeVersion: 2,
      selection: {},
    },
  });
  f.release.state.phase = "Succeeded";
  expect(await f.refresh()).toBe(false);
  expect(await f.runtime()).toMatchObject({
    mode: "observe",
    ownershipConfirmed: false,
    version: 2,
  });
});
