import { afterEach, beforeEach, expect } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { readFile, rm } from "node:fs/promises";
import type { Database } from "#infrastructure/database.ts";
import type { CredentialCipher } from "#application/security.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { queueNativeArchiveCleanup } from "#infrastructure/native-archive/continuation.ts";
import { observeArchiveCleanup } from "./fixtures/observe.ts";
import { CleanupNativeArchiveInputSchema } from "#shared/native-recovery/archive.ts";
import { nativeArchiveFixture } from "./test-fixture.ts";
import { createNativeArchiveFileActivities } from "./activities.ts";

export async function releaseArchiveRecoveryPrecondition(
  db: Database,
  input: { mediaId: string; actorId: string; recoveryEpoch: number },
) {
  await db.recoveryHold.updateMany({
    where: { mediaId: input.mediaId, edition: "default" },
    data: { releasedAt: new Date(), releasedById: input.actorId },
  });
  await db.mediaIntent.updateMany({
    where: { mediaId: input.mediaId, edition: "default" },
    data: { automationEpoch: input.recoveryEpoch, desiredPresence: true },
  });
}

export async function queueCleanupContinuation(
  db: Database,
  row: { id: string; version: number },
) {
  const operationId = await db.$transaction((tx) =>
    queueNativeArchiveCleanup(tx, {
      continuationId: row.id,
      expectedVersion: row.version,
    }),
  );
  const operation = await db.operation.findUniqueOrThrow({
    where: { id: z.uuid().parse(operationId) },
  });
  return CleanupNativeArchiveInputSchema.parse(operation.payload);
}

export async function readyArchiveCleanup(
  db: Database,
  cipher: CredentialCipher,
  options: { publicationAgeDays?: number; observe?: boolean } = {},
) {
  const f = await nativeArchiveFixture(db, cipher, {
    chain: 2,
    publicationAgeDays: options.publicationAgeDays ?? 8,
    withArchiveSubtitles: true,
  });
  try {
    await f.prepare();
    await f.apply();
    await releaseArchiveRecoveryPrecondition(db, {
      mediaId: f.file.media.id,
      actorId: f.prior.actor.id,
      recoveryEpoch: f.runtime.recoveryEpoch,
    });
    const row = await db.nativeArchiveCleanupContinuation.findFirstOrThrow({
      where: { originalCleanupId: f.first.id },
    });
    const input = await queueCleanupContinuation(db, row);
    const observeCleanup = () =>
      observeArchiveCleanup(f.observerContext, input);
    if (options.observe !== false) await observeCleanup();
    return {
      ...f,
      db,
      continuation: row,
      input,
      observeCleanup,
      activities: createNativeArchiveFileActivities(f.context, f.execution),
    };
  } catch (error) {
    await rm(f.file.directory, { recursive: true, force: true });
    throw error;
  }
}

export function archiveCleanupHarness() {
  const harness = automationTestHarness();
  let current: Awaited<ReturnType<typeof readyArchiveCleanup>> | undefined;
  beforeEach(async () => {
    current = await readyArchiveCleanup(harness.database(), harness.cipher);
  });
  afterEach(async () => {
    if (current !== undefined)
      await rm(current.file.directory, { recursive: true, force: true });
  });
  return {
    harness,
    fixture: () => {
      if (current === undefined)
        throw new Error("Archive cleanup fixture missing");
      return current;
    },
  };
}

export async function assertArchiveCleanupUnchanged(
  db: Database,
  target: {
    continuationId: string;
    asset: { id: string };
    filename: string;
    bytes: Buffer;
  },
  continuationMatch: Record<string, unknown>,
) {
  expect(await readFile(target.filename)).toEqual(target.bytes);
  expect(
    await db.libraryAsset.findUniqueOrThrow({ where: { id: target.asset.id } }),
  ).toEqual(target.asset);
  expect(
    await db.nativeArchiveCleanupContinuation.findUniqueOrThrow({
      where: { id: target.continuationId },
    }),
  ).toMatchObject(continuationMatch);
}

export async function expectSigkillCrash(scriptUrl: URL, configPath: string) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(scriptUrl), configPath],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
  );
  let diagnostics = "";
  child.stderr.on("data", (chunk: Buffer) => {
    diagnostics += chunk.toString();
  });
  const exit: unknown[] = await once(child, "exit");
  expect(exit[1], diagnostics).toBe("SIGKILL");
}
