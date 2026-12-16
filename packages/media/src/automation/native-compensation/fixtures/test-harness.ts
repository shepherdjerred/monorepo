import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";
import { rm } from "node:fs/promises";
import { z } from "zod";
import type { CredentialCipher } from "#application/security.ts";
import type { Database } from "#infrastructure/database.ts";
import { automationTestHarness } from "#testing/automation.ts";
import {
  NativeCompensationCompletionSchema,
  type NativeCompensationActivityInput,
} from "#shared/native-recovery/compensation-runtime.ts";
import { nativeCompensationFixture } from "#automation/native-compensation/test-fixture.ts";
import { reconcileCompensationHousehold } from "./household.ts";

type CompensationFixture = Awaited<
  ReturnType<typeof nativeCompensationFixture>
>;

export function observedCompensationHarness(
  options: { assertObserveReady?: boolean } = {},
) {
  const harness = automationTestHarness();
  let fixture: CompensationFixture | undefined;
  let activity: NativeCompensationActivityInput | undefined;
  beforeEach(async () => {
    fixture = await nativeCompensationFixture(
      harness.database(),
      harness.context().cipher,
    );
    await fixture.prepare();
    activity = await fixture.apply();
    const observed = await fixture.observe(activity);
    if (options.assertObserveReady === true) {
      expect(observed).toEqual({ status: "ready", reason: null });
    }
  });
  afterEach(async () => {
    if (fixture !== undefined)
      await rm(fixture.file.directory, { recursive: true, force: true });
    fixture = undefined;
    activity = undefined;
  });
  return {
    harness,
    current: () => {
      if (fixture === undefined || activity === undefined)
        throw new Error("Prepared compensation fixture missing");
      return { f: fixture, input: activity, db: harness.database() };
    },
  };
}

export async function completeCompensation(
  db: Database,
  f: CompensationFixture,
  input: NativeCompensationActivityInput,
) {
  await f.observe(input);
  expect(await f.activities.compensateNativePublicationFiles(input)).toEqual({
    status: "compensated",
    reason: null,
  });
  const row =
    await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
      where: { id: input.continuationId },
    });
  return {
    row,
    completion: NativeCompensationCompletionSchema.parse(row.completion),
  };
}

export async function assertHistoricalTransitionUnchanged(
  db: Database,
  f: Pick<CompensationFixture, "interrupted" | "transition" | "beforeRestore">,
) {
  expect(
    await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: f.interrupted.attempt.id },
    }),
  ).toEqual(f.beforeRestore.attempt);
  expect(
    await db.mediaPublicationTransition.findUniqueOrThrow({
      where: { id: f.transition.id },
    }),
  ).toEqual(f.beforeRestore.transition);
}

async function prepareCompensatedPublication(
  db: Database,
  cipher: CredentialCipher,
) {
  const fixture = await nativeCompensationFixture(db, cipher);
  await fixture.prepare();
  const inverse = await fixture.apply();
  await fixture.observe(inverse);
  expect(
    await fixture.activities.compensateNativePublicationFiles(inverse),
  ).toEqual({ status: "compensated", reason: null });
  await reconcileCompensationHousehold(db, {
    owner: fixture.prior.actor,
    requester: fixture.file.user,
    mediaIds: fixture.published.entry.mediaIds,
    kind: "movie",
    serverMachineId: "server",
  });
  const row =
    await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
      where: { id: inverse.continuationId },
    });
  const activity: NativeCompensationActivityInput = {
    ...inverse,
    operationId: z.uuid().parse(row.publicationCoordinatorOperationId),
  };
  return { fixture, activity };
}

export function compensatedPublicationHarness(
  scope: "beforeAll" | "beforeEach",
) {
  const harness = automationTestHarness();
  const directories: string[] = [];
  let state:
    | {
        fixture: CompensationFixture;
        activity: NativeCompensationActivityInput;
      }
    | undefined;
  const setup = async () => {
    state = await prepareCompensatedPublication(
      harness.database(),
      harness.context().cipher,
    );
    directories.push(state.fixture.file.directory);
  };
  if (scope === "beforeAll") beforeAll(setup, 60_000);
  else beforeEach(setup);
  afterAll(async () => {
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });
  return {
    harness,
    get fixture() {
      if (state === undefined)
        throw new Error("Compensated publication fixture missing");
      return state.fixture;
    },
    get activity() {
      if (state === undefined)
        throw new Error("Compensated publication activity missing");
      return state.activity;
    },
  };
}

export async function assertCompensationPublicationHeld(
  db: Database,
  continuationId: string,
  mediaId: string,
) {
  const row =
    await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
      where: { id: continuationId },
    });
  expect(row.fenceRelease).toBeNull();
  expect(row.verifiedPublication).toBeNull();
  const media = await db.mediaItem.findUniqueOrThrow({
    where: { id: mediaId },
  });
  expect(media.availability).toBe("importing");
}
