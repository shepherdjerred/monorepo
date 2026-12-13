import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { nativeNetworkFixture } from "#migration/native-network/test-fixture.ts";
import { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import { prepareMediaRestore } from "#infrastructure/recovery.ts";
import { refreshMediaRuntimeAuthorities } from "#automation/network.ts";
import { refreshWriterLease } from "#infrastructure/handoff/lease.ts";
import { runtimeAuthority } from "#infrastructure/handoff/authority.ts";
import { assertWritersQuiescent } from "#migration/native-network/evidence.ts";
import { LEGACY_DEPLOYMENTS } from "#integrations/legacy-observer/config.ts";
import { NativeStorageAuthoritySchema } from "#shared/canonical-storage.ts";
import { retirementObserver } from "./observer.ts";
import { retirementForEpoch, RETIREMENT_KIND } from "./proof.ts";

const harness = automationTestHarness();

async function fixture() {
  const db = harness.database();
  await db.applicationEvent.deleteMany({ where: { kind: RETIREMENT_KIND } });
  await db.legacyWriterLease.deleteMany();
  const f = await nativeNetworkFixture(db, harness.context().cipher);
  const { recoveryEpoch, version } = await db.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: { mode: "active", ownershipConfirmed: true },
  });
  await db.mediaStorageAuthority.updateMany({ data: { recoveryEpoch } });
  const claims = [...new Set(f.canonical.mounts.map((m) => m.pvcName))];
  const installation = { postgresUid: "postgres-instance", claimNames: claims };
  const stopped = { ...f.quiescence, installation };
  const admin = new PrismaAdminApplication(db, harness.context().cipher);
  const input = { expectedEpoch: recoveryEpoch, expectedVersion: version };
  const approve = () =>
    admin.retireWriters(f.actor, "approve-retirement", input);
  await refreshWriterLease(db, async () => stopped);
  const raw = {
    ...stopped,
    controllers: [],
    quiescent: false,
    blockers: LEGACY_DEPLOYMENTS.map((name) => ({
      kind: "Deployment",
      name,
      code: "target_missing",
    })),
  };
  const observer = {
    ...f.context.observer,
    observe: async (_signal?: AbortSignal, retained?: readonly string[]) => ({
      ...raw,
      installation: { ...installation, claimNames: [...(retained ?? [])] },
      capturedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 90_000).toISOString(),
    }),
    observeMountBindings: async () => {
      throw new Error("Deleted source mounts cannot be read");
    },
  };
  const refresh = () => refreshMediaRuntimeAuthorities(db, observer);
  return {
    db,
    f,
    stopped,
    admin,
    approve,
    epoch: recoveryEpoch,
    input,
    observer,
    refresh,
    installation,
  };
}

test("an owner seals both original receipts, then ordinary renewal survives deletion and a new file worker", async () => {
  const { db, f, admin, input, approve, observer, refresh, epoch } =
    await fixture();
  expect(() =>
    admin.retireWriters({ ...f.actor, role: "member" }, "not-owner", input),
  ).toThrow();
  await expect(
    admin.retireWriters(f.actor, "stale", {
      ...input,
      expectedVersion: input.expectedVersion + 1,
    }),
  ).rejects.toMatchObject({ status: 409 });
  const receipt = await approve();
  expect(await approve()).toEqual(receipt);
  const saved = await retirementForEpoch(db, epoch);
  expect(saved?.approval.roots).toEqual(f.roots);
  for (const mount of f.canonical.mounts) mount.podUid = "replacement-pod";
  await refresh();
  const native = await retirementObserver(db, observer).observe();
  expect(native.controllers).toEqual([]);
  expect(native.retirement?.absent).toEqual(LEGACY_DEPLOYMENTS);
  expect(() => assertWritersQuiescent(native)).not.toThrow();
  expect(() =>
    assertWritersQuiescent({ ...f.quiescence, controllers: [] }),
  ).toThrow();
  const rows = await db.mediaStorageAuthority.findMany();
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.workerPodUid).toBe("replacement-pod");
    expect(
      NativeStorageAuthoritySchema.parse(row.evidence).approvedRoots,
    ).toEqual(f.roots);
  }
  expect(await runtimeAuthority(db)).toEqual({ epoch, active: true });
  const lease = await db.legacyWriterLease.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  expect(lease.revokedAt).toBeNull();
});

test.each([
  "no-approval",
  "missing-postgres",
  "changed-volume",
  "recreated-controller",
  "unknown-writer",
  "missing-storage-authority",
  "missing-retirement-approval",
])(
  "a %s observation never grants a new lease after deletion",
  async (reason) => {
    const { db, approve, observer, epoch, installation, f, stopped } =
      await fixture();
    if (reason !== "no-approval") await approve();
    if (reason === "missing-postgres")
      installation.postgresUid = "new-postgres";
    if (reason === "changed-volume") {
      for (const mount of f.canonical.mounts)
        mount.volumePath = "another-directory";
    }
    if (reason === "missing-storage-authority")
      await db.mediaStorageAuthority.delete({
        where: { rootPath: "/data/movies" },
      });
    if (reason === "missing-retirement-approval")
      await db.applicationEvent.deleteMany({
        where: { kind: RETIREMENT_KIND },
      });
    const guarded = {
      ...observer,
      observe: async (signal?: AbortSignal, names?: readonly string[]) => {
        const inventory = await observer.observe(signal, names);
        if (reason === "recreated-controller")
          return {
            ...stopped,
            controllers: stopped.controllers.map((c) => ({
              ...c,
              uid: c.uid + "-new",
            })),
          };
        if (reason === "unknown-writer")
          inventory.blockers.push({
            kind: "Pod",
            name: "rogue",
            code: "live_or_unknown_pod",
          });
        return inventory;
      },
    };
    await refreshMediaRuntimeAuthorities(db, guarded);
    expect(await runtimeAuthority(db)).toEqual({ epoch, active: false });
    const lease = await db.legacyWriterLease.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    expect(lease.revokedAt).not.toBeNull();
  },
);

test("restore requires another owner confirmation and never trusts an old epoch or a different PostgreSQL installation", async () => {
  const { db, approve, refresh, admin, f, epoch, installation, observer } =
    await fixture();
  await approve();
  await refresh();
  const recoveryId = crypto.randomUUID();
  const restoration = await prepareMediaRestore(db, {
    recoveryId,
    expectedEpoch: epoch,
    reason: "Disposable restore fixture",
  });
  const runtime = await admin.runtime(f.actor);
  const input = {
    expectedVersion: runtime.version,
    expectedEpoch: restoration.recoveryEpoch,
    recoveryId,
  };
  installation.postgresUid = "another-installation";
  await refresh();
  await expect(
    admin.retireWriters(f.actor, "other-cluster", input),
  ).rejects.toMatchObject({ status: 409 });
  installation.postgresUid = "postgres-instance";
  await refresh();
  const raw = await retirementObserver(db, observer).observe();
  expect(raw.quiescent).toBe(false);
  await expect(
    admin.retireWriters(f.actor, "wrong-id", {
      ...input,
      recoveryId: crypto.randomUUID(),
    }),
  ).rejects.toMatchObject({ status: 409 });
  await admin.retireWriters(f.actor, "restored-approval", input);
  const native = await retirementObserver(db, observer).observe();
  expect(native.retirement?.recoveryEpoch).toBe(input.expectedEpoch);
  expect(native.quiescent).toBe(true);
  expect(await runtimeAuthority(db)).toEqual({
    epoch: input.expectedEpoch,
    active: false,
  });
});
