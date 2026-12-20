import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  assertHistoricalTransitionUnchanged,
  observedCompensationHarness,
} from "#automation/native-compensation/fixtures/test-harness.ts";
import { compensationInvocation } from "#automation/native-compensation/execution.ts";
import { executeNativeCompensation } from "#automation/native-compensation/execute.ts";
import { testCompensationExecution } from "#automation/native-compensation/test-fixture.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import { publicationReferences } from "#automation/publication-proof/participants.ts";
import { inspectPublicationRecords } from "#filesystem/publication-proof/records.ts";
import { NativeCompensationDescriptorSchema } from "#shared/native-recovery/compensation.ts";
import type { NativeCompensationExecutionContext } from "#shared/native-recovery/compensation-runtime.ts";
import { readCompletedNativeCompensationState } from "#infrastructure/native-compensation/state.ts";

const { harness, current: currentCompensation } = observedCompensationHarness();

async function prepareDurableInverse() {
  const { f, input, db } = currentCompensation();
  const interrupted = new Error(
    "Interrupt final SQL commit after durable inverse",
  );
  const context = {
    ...f.context,
    files: {
      ...f.context.files,
      checkpoint: async (phase: string) => {
        await f.context.files.checkpoint(phase);
        if (phase === "native-compensation-before-commit") throw interrupted;
      },
    },
  };
  await expect(
    executeNativeCompensation(
      compensationInvocation(context, testCompensationExecution()),
      input,
    ),
  ).rejects.toBe(interrupted);
  const pending =
    await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
      where: { id: input.continuationId },
    });
  expect(pending.executionEvidence).not.toBeNull();
  expect(pending.completion).toBeNull();
  await f.observe(input);
  return pending.executionEvidence;
}

/** A short original SDK clock, born after actual preparation; never refreshed. */
function originalExecution(): NativeCompensationExecutionContext {
  const expiresAtMs = Date.now() + 2000;
  const monotonicDeadline = performance.now() + 2000;
  const signal = new AbortController().signal;
  const assertActive = () => {
    signal.throwIfAborted();
    if (Date.now() >= expiresAtMs || performance.now() >= monotonicDeadline)
      throw new Error("Original compensation SDK deadline expired");
  };
  return {
    expiresAtMs,
    signal,
    assertActive,
    checkpoint: () => {
      assertActive();
      return Promise.resolve();
    },
  };
}

async function installCommitObservation(delay: boolean) {
  const { input: activity, db } = currentCompensation();
  const continuationId = z.uuid().parse(activity.continuationId);
  await db.$executeRawUnsafe(
    'CREATE SEQUENCE "compensation_sdk_commit_visits"',
  );
  await db.$executeRawUnsafe(
    'CREATE TABLE "compensation_sdk_original_deadline" ("deadlineMs" bigint NOT NULL)',
  );
  // The literal inputs are a validated UUID and boolean. The original deadline
  // is bound once after this fixture DDL, before the actual execution begins.
  // Observer setup must not consume the activity's original two-second clock.
  // The sleeper observes the real physical completion transaction only, not the
  // earlier execution-record transaction. It never implements the fence itself.
  await db.$executeRawUnsafe(`CREATE FUNCTION compensation_sdk_commit_observe() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE original_deadline numeric;
    BEGIN
      IF EXISTS (SELECT 1 FROM "NativePublicationCompensationContinuation"
        WHERE id='${continuationId}'::text AND completion IS NOT NULL) THEN
        SELECT "deadlineMs" INTO STRICT original_deadline FROM "compensation_sdk_original_deadline";
        IF NEW."deadlineMs" <> original_deadline OR
          current_setting('media.plex_deadline_ms')::numeric <> original_deadline THEN
          RAISE EXCEPTION 'Compensation commit did not retain the original SDK minimum';
        END IF;
        IF extract(epoch FROM clock_timestamp()) * 1000 >= original_deadline THEN
          RAISE EXCEPTION 'Compensation reached deferred COMMIT after the original SDK deadline';
        END IF;
        PERFORM nextval('compensation_sdk_commit_visits');
        IF ${delay ? "TRUE" : "FALSE"} THEN
          PERFORM pg_sleep(GREATEST(0, (original_deadline - extract(epoch FROM clock_timestamp()) * 1000) / 1000)::double precision + 0.025);
        END IF;
      END IF;
      RETURN NULL;
    END $$`);
  await db.$executeRawUnsafe(`CREATE CONSTRAINT TRIGGER aa_compensation_sdk_commit_observe
    AFTER INSERT OR UPDATE ON "PlexDeadlineValidation"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    EXECUTE FUNCTION compensation_sdk_commit_observe()`);
  const triggers = await db.$queryRaw<
    {
      name: string;
      deferred: boolean;
      initiallyDeferred: boolean;
      enabled: string;
    }[]
  >`SELECT tgname AS name, tgdeferrable AS deferred, tginitdeferred AS "initiallyDeferred", tgenabled::text AS enabled
    FROM pg_trigger WHERE tgrelid='"PlexDeadlineValidation"'::regclass
      AND tgname IN ('aa_compensation_sdk_commit_observe','plex_validate_transaction_deadline') ORDER BY tgname`;
  expect(triggers).toEqual([
    {
      name: "aa_compensation_sdk_commit_observe",
      deferred: true,
      initiallyDeferred: true,
      enabled: "O",
    },
    {
      name: "plex_validate_transaction_deadline",
      deferred: true,
      initiallyDeferred: true,
      enabled: "O",
    },
  ]);
}

async function removeCommitObservation() {
  const db = harness.database();
  await db.$executeRawUnsafe(
    'DROP TRIGGER IF EXISTS aa_compensation_sdk_commit_observe ON "PlexDeadlineValidation"',
  );
  await db.$executeRawUnsafe(
    "DROP FUNCTION IF EXISTS compensation_sdk_commit_observe()",
  );
  await db.$executeRawUnsafe(
    'DROP SEQUENCE IF EXISTS "compensation_sdk_commit_visits"',
  );
  await db.$executeRawUnsafe(
    'DROP TABLE IF EXISTS "compensation_sdk_original_deadline"',
  );
}

async function assertDurableInverse() {
  const { f: fixture, input: activity, db } = currentCompensation();
  const row =
    await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
      where: { id: activity.continuationId },
    });
  const descriptor = NativeCompensationDescriptorSchema.parse(row.descriptor);
  const plan = descriptor.scope.intent.entries.map((item) => item.entry);
  const observed = await inspectPublicationRecords(
    fixture.context.files.roots.movies,
    {
      transitionId: fixture.transition.id,
      continuationId: activity.continuationId,
      maxRecords: plan.reduce(
        (sum, entry) => sum + 12 + entry.previousSidecars.length * 8,
        0,
      ),
      maxRecordBytes:
        Buffer.byteLength(JSON.stringify(publicationReferences(plan))) * 64 +
        262_144,
      checkpoint: () => Promise.resolve(),
    },
  );
  expect(
    observed.records.some(
      ({ record }) => record.effect.step === "journal_complete",
    ),
  ).toBe(true);
  expect(
    observed.records.some(
      ({ record }) => record.effect.step === "rollback_publish_rename",
    ),
  ).toBe(true);
  const retained = observed.records.find(
    ({ record }) =>
      record.subtitleId === null &&
      record.effect.step === "rollback_rejected_link",
  )?.record.effect;
  if (retained?.step !== "rollback_rejected_link" || retained.target === null)
    throw new Error("Actual retained successor ACK missing");
  expect(
    await readFile(
      path.join(
        fixture.context.files.roots.movies[retained.target.root],
        retained.target.path,
      ),
      "utf8",
    ),
  ).toBe(fixture.interrupted.content);
  expect(
    await readFile(
      workerFilePath(fixture.file.context, fixture.canonicalPath),
      "utf8",
    ),
  ).toBe(fixture.published.content);
  await observed.assertUnchanged();
}

test.each([false, true])(
  "actual inverse completion respects original SDK deadline at deferred COMMIT, delay=%s",
  async (delay) => {
    const { f: fixture, input: activity, db } = currentCompensation();
    const before =
      await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
        where: { id: activity.continuationId },
      });
    let beforeCommit = false;
    const context = {
      ...fixture.context,
      files: {
        ...fixture.context.files,
        checkpoint: async (phase: string) => {
          await fixture.context.files.checkpoint(phase);
          if (phase === "native-compensation-before-commit")
            beforeCommit = true;
        },
      },
    };
    try {
      // Prepare the native journal on a prior interrupted attempt. The retry
      // still captures its original SDK deadline before discovery and uses it
      // through the final PostgreSQL commit.
      const preparedEvidence = await prepareDurableInverse();
      await installCommitObservation(delay);
      const execution = originalExecution();
      const deadline = z.number().int().positive().parse(execution.expiresAtMs);
      await db.$executeRaw`INSERT INTO "compensation_sdk_original_deadline" ("deadlineMs") VALUES (${deadline})`;
      const running = executeNativeCompensation(
        compensationInvocation(context, execution),
        activity,
      );
      await (delay
        ? expect(running).rejects.toThrow(
            "Plex authority deadline missing or expired",
          )
        : running);
      expect(beforeCommit).toBe(true);
      // A sequence is nontransactional: this proves the actual deferred event ran
      // after the final JavaScript checks, even though its transaction rolled back.
      expect(
        await db.$queryRaw`SELECT is_called FROM compensation_sdk_commit_visits`,
      ).toEqual([{ is_called: true }]);
      expect(
        await db.$queryRaw`SELECT * FROM "PlexDeadlineValidation"`,
      ).toEqual([]);
      const current =
        await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
          where: { id: activity.continuationId },
        });
      expect(current.descriptor).toEqual(before.descriptor);
      expect(current.descriptorHash).toBe(before.descriptorHash);
      expect(current.executionEvidence).toEqual(preparedEvidence);
      const completed = await db.$transaction((tx) =>
        readCompletedNativeCompensationState(tx, activity),
      );
      if (delay) {
        expect(current.completion).toBeNull();
        expect(current.verifiedPublication).toBeNull();
        expect(current.fenceRelease).toBeNull();
        expect(completed).toBeNull();
        await assertHistoricalTransitionUnchanged(db, fixture);
        expect(
          await db.acquisitionReservation.count({
            where: { attemptId: fixture.interrupted.attempt.id },
          }),
        ).toBe(1);
      } else {
        expect(current.state).toBe("compensated");
        expect(current.completion).not.toBeNull();
        expect(completed).not.toBeNull();
      }
      await assertDurableInverse();
    } finally {
      await removeCommitObservation();
    }
  },
);
