import { rm } from "node:fs/promises";
import { afterEach, beforeAll, expect } from "vitest";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";

export function managedSeriesTestHarness(options?: {
  upgradeBitrateKbps?: number;
}) {
  const harness = automationTestHarness();
  const directories: string[] = [];
  let original: Uint8Array | undefined;
  let upgrade: Uint8Array | undefined;
  beforeAll(async () => {
    original = await movieVideoFixture(1280);
    upgrade = await movieVideoFixture(1920, undefined, {
      bitrateKbps: options?.upgradeBitrateKbps ?? 160_000,
    });
  });
  afterEach(async () => {
    for (const directory of directories.splice(0))
      await rm(directory, { recursive: true, force: true });
  });
  return {
    database: () => harness.database(),
    context: () => harness.context(),
    fixture: () => harness.fixture(),
    trackDirectory: (directory: string) => {
      directories.push(directory);
    },
    videos: () => {
      if (original === undefined || upgrade === undefined)
        throw new Error("Managed series video fixtures not initialized");
      return { original, upgrade };
    },
  };
}

export async function submitAndObserveReady<TInput>(
  acquired: {
    submitMediaTorrent: (input: TInput) => Promise<unknown>;
    observeMediaAcquisition: (input: TInput) => Promise<unknown>;
  },
  input: TInput,
  expectedReason: string | null = null,
) {
  expect(await acquired.submitMediaTorrent(input)).toEqual({
    status: "submitted",
    reason: null,
  });
  expect(await acquired.observeMediaAcquisition(input)).toEqual({
    status: "ready",
    reason: expectedReason,
  });
}

export async function stageManagedAttempt<TCommand>(f: {
  reserve: () => Promise<TCommand>;
  acquired: {
    submitMediaTorrent: (input: TCommand) => Promise<unknown>;
    observeMediaAcquisition: (input: TCommand) => Promise<unknown>;
  };
  physical: {
    inspectAndStageMedia: (input: TCommand) => Promise<unknown>;
  };
}) {
  const command = await f.reserve();
  await submitAndObserveReady(f.acquired, command);
  expect(await f.physical.inspectAndStageMedia(command)).toEqual({
    status: "staged",
  });
  return command;
}

export async function stageAndPublishManagedAttempt<TCommand>(
  physical: {
    inspectAndStageMedia: (input: TCommand) => Promise<unknown>;
    promoteMediaFiles: (input: TCommand) => Promise<unknown>;
  },
  publication: {
    publishMediaToPlex: (input: TCommand) => Promise<unknown>;
  },
  command: TCommand,
) {
  expect(await physical.inspectAndStageMedia(command)).toEqual({
    status: "staged",
  });
  expect(await physical.promoteMediaFiles(command)).toEqual({
    status: "published",
  });
  expect(await publication.publishMediaToPlex(command)).toEqual({
    status: "available",
    reason: null,
  });
}

export async function reserveAndLoseAddReply<TCommand>(f: {
  reserve: () => Promise<TCommand>;
  wire: { control: { loseReply: boolean } };
  acquired: {
    submitMediaTorrent: (input: TCommand) => Promise<unknown>;
  };
}) {
  const command = await f.reserve();
  f.wire.control.loseReply = true;
  expect(await f.acquired.submitMediaTorrent(command)).toMatchObject({
    status: "blocked",
  });
  return command;
}

export async function expectMaintainTorrentAttempt(
  db: Database,
  attemptId: string,
  expected: Record<string, unknown>,
  wire: { additions: () => number },
) {
  const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
    include: { torrent: true },
  });
  expect(attempt).toMatchObject(expected);
  expect(
    await db.operation.count({
      where: {
        kind: "maintain_torrent",
        targetId: z.uuid().parse(attempt.torrentId),
      },
    }),
  ).toBe(1);
  expect(wire.additions()).toBe(1);
  return attempt;
}
