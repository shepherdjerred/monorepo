import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { grantTestManagedStorage } from "#testing/managed-storage.ts";
import { writerObservation } from "#testing/authority.ts";
import { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import { refreshWriterLease } from "#infrastructure/handoff/lease.ts";
import { resolveNativeStorageRoots } from "#infrastructure/native-recovery/storage-provenance.ts";
import { retirementForEpoch } from "./proof.ts";

const harness = automationTestHarness();

test("ordinary managed-only startup plus a fresh exact stopped lease cannot authorize permanent retirement", async () => {
  const db = harness.database();
  const admin = new PrismaAdminApplication(db, harness.context().cipher);
  const owner = await db.mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: "Owner",
      role: "owner",
    },
  });
  await grantTestManagedStorage(db);
  const state = await admin.runtime(owner);
  const active = await admin.setRuntime(owner, "activate-managed", {
    expectedVersion: state.version,
    mode: "active",
  });
  const roots = await resolveNativeStorageRoots(db);
  expect(roots.map((root) => root.receipt.kind)).toEqual([
    "managed",
    "managed",
  ]);
  await refreshWriterLease(db, async () => ({
    ...writerObservation(true),
    installation: {
      postgresUid: "fixture-postgres",
      claimNames: ["fixture-library"],
    },
  }));
  const lease = await db.legacyWriterLease.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  expect(lease.revokedAt).toBeNull();
  await expect(
    admin.retireWriters(owner, "managed-only-retirement", {
      expectedEpoch: active.recoveryEpoch,
      expectedVersion: active.version,
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(await retirementForEpoch(db, active.recoveryEpoch)).toBeNull();
});
