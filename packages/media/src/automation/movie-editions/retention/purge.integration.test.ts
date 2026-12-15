import { expect, test } from "vitest";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { requestTestMovieV4 } from "#testing/movie-v4.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { queueOperation } from "#automation/store.ts";
import { observeRequesterWatch } from "#automation/watch.ts";
import { ManifestSchema } from "#filesystem/operations-types.ts";
import {
  MovieEditionKeySchema,
  type MovieEditionKey,
} from "#shared/movie-editions/registry.ts";
import { MovieOperationV4Schema } from "#shared/movie-editions/lifecycle/automation-v4.ts";
import { evaluateMovieRetentionV4 } from "./evaluate.ts";
import { purgeMovieFilesV4 } from "./purge.ts";
import { movieVideoFixtureHooks } from "#automation/movie-editions/test-support.ts";
import {
  applyRetentionProtectionChange,
  createContentProofExpiryContext,
  prepareQuarantineDecision,
  quarantineRetentionFixture,
  readQuarantinedManifestFiles,
  retentionFileInvocation,
  snapshotRetentionCoreState,
  type RetentionFixture as Fixture,
} from "./test-support.ts";

const videoHooks = movieVideoFixtureHooks();
const real = () => new Date();
const elapsed = () => new Date(Date.now() + 8 * 86_400_000);

function files(f: Fixture, now: () => Date) {
  return retentionFileInvocation(f, now);
}

async function ready(edition: MovieEditionKey, otherCut = false) {
  const otherEdition =
    edition === "directors_cut" ? "final_cut" : "directors_cut";
  const { f, input, decisionId } = await prepareQuarantineDecision(
    videoHooks.bytes(),
    videoHooks.trackCloser,
    edition,
    otherCut
      ? async (fixture) => {
          await requestTestMovieV4(
            fixture.db,
            fixture.source.user,
            fixture.scope.mediaId,
            otherEdition,
          );
        }
      : undefined,
  );
  await quarantineRetentionFixture(f, decisionId, elapsed);
  return { f, input, otherEdition };
}

async function evaluate(
  f: Fixture,
  input: z.infer<typeof MovieOperationV4Schema>,
  now: () => Date,
) {
  const execution = testPlexBindingExecution();
  const budget = new PublicationAuthorityReadBudget();
  const result = await evaluateMovieRetentionV4(
    { ...f.context, now, movieManagement: { execution, budget } },
    input,
    execution,
  );
  expect(() => budget.consume(0)).not.toThrow();
  return result;
}

async function laterCommand(f: Fixture) {
  const target = await f.db.mediaIntent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: f.scope.mediaId, edition: f.scope.edition },
    },
  });
  const operationId = await f.db.$transaction((tx) =>
    queueOperation(tx, {
      key: `synthetic-later-movie-purge:${crypto.randomUUID()}`,
      kind: "retain_movie_edition_v4",
      targetId: f.scope.mediaId,
      payload: {
        schemaVersion: 4,
        scope: f.scope,
        mediaId: f.scope.mediaId,
        generation: target.generation,
      },
    }),
  );
  const operation = await f.db.operation.findUniqueOrThrow({
    where: { id: operationId },
  });
  return MovieOperationV4Schema.parse(
    z.object(MovieOperationV4Schema.shape).parse(operation.payload),
  );
}

function state(f: Fixture, decisionId: string) {
  return snapshotRetentionCoreState(f, decisionId, {
    includeCoverage: true,
    includeHistory: true,
  });
}

function quarantinedBytes(f: Fixture, decisionId: string) {
  return readQuarantinedManifestFiles(f, decisionId);
}

async function assertNoPurgeJournals(f: Fixture, operationId: string) {
  const journals = await readdir(
    path.join(f.source.files.roots.movies.control, "journal"),
  );
  expect(
    journals.filter((name) => name.startsWith(`${operationId}-purge-`)),
  ).toEqual([]);
}

async function assertPurgeJournals(
  f: Fixture,
  operationId: string,
  original: Awaited<ReturnType<typeof quarantinedBytes>>,
) {
  for (const file of original) {
    await expect(access(file.source)).rejects.toMatchObject({ code: "ENOENT" });
    const id = `${operationId}-purge-${file.quarantineId}`;
    expect(
      ManifestSchema.parse(
        JSON.parse(
          await readFile(
            path.join(
              f.source.files.roots.movies.control,
              "journal",
              `${id}.json`,
            ),
            "utf8",
          ),
        ),
      ),
    ).toMatchObject({
      operationId: id,
      kind: "purge",
      source: file.source,
      target: file.source,
      sha256: file.checksum,
      phase: "complete",
      previousSha256: null,
    });
  }
}

test.each(MovieEditionKeySchema.options)(
  "%s respects the real quarantine window and a later command purges its exact video and both captions",
  async (edition) => {
    const { f, input, otherEdition } = await ready(edition, true);
    const before = await state(f, input.decisionId);
    const original = await quarantinedBytes(f, input.decisionId);
    const other = await f.db.mediaIntent.findUniqueOrThrow({
      where: {
        mediaId_edition: { mediaId: f.scope.mediaId, edition: otherEdition },
      },
    });
    expect(await evaluate(f, f.input, real)).toMatchObject({
      status: "grace",
      decisionId: input.decisionId,
      wakeAt: before.decision.purgeAfter?.toISOString(),
    });
    await expect(
      purgeMovieFilesV4(files(f, real), input),
    ).rejects.toMatchObject({ reason: "retention_not_due" });
    expect(await quarantinedBytes(f, input.decisionId)).toEqual(original);
    await assertNoPurgeJournals(f, input.operationId);
    const later = await laterCommand(f);
    expect(later.operationId).not.toBe(input.operationId);
    expect(await evaluate(f, later, elapsed)).toMatchObject({
      status: "purge",
      decisionId: input.decisionId,
    });
    const purgeInput = { ...input, operationId: later.operationId };
    await purgeMovieFilesV4(files(f, elapsed), purgeInput);
    await assertPurgeJournals(f, later.operationId, original);
    const after = await state(f, input.decisionId);
    expect(after.asset).toMatchObject({
      state: "purged",
      edition,
      version: f.asset.version + 2,
      path: before.asset.path,
    });
    expect(after.asset.coverage).toHaveLength(1);
    expect(after.asset.coverage[0]).toMatchObject({
      current: false,
      mediaId: f.scope.mediaId,
      edition,
    });
    for (const subtitle of before.asset.subtitles) {
      expect(
        after.asset.subtitles.find((row) => row.id === subtitle.id),
      ).toEqual(
        subtitle.state === "quarantined"
          ? {
              ...subtitle,
              state: "purged",
              videoVersion: after.asset.version,
              version: subtitle.version + 1,
            }
          : subtitle,
      );
    }
    expect(after.decision).toMatchObject({
      state: "purged",
      version: before.decision.version + 1,
      manifest: before.decision.manifest,
      quarantinedAt: before.decision.quarantinedAt,
      purgeAfter: before.decision.purgeAfter,
      evidence: { purgeOperationId: later.operationId },
    });
    expect(after.parent).toEqual(before.parent);
    expect(after.publication).toEqual(before.publication);
    expect(after.pointer).toEqual(before.pointer);
    expect(after.history).toEqual(before.history);
    expect(
      await f.db.mediaIntent.findUniqueOrThrow({
        where: { mediaId_edition: { mediaId: f.scope.mediaId, edition } },
      }),
    ).toMatchObject({ availability: "removed" });
    expect(
      await f.db.mediaIntent.findUniqueOrThrow({
        where: {
          mediaId_edition: { mediaId: f.scope.mediaId, edition: otherEdition },
        },
      }),
    ).toEqual(other);
    expect(
      await f.db.operation.findUniqueOrThrow({
        where: { id: later.operationId },
      }),
    ).toMatchObject({ result: null });
    const acknowledgement = files(f, real);
    await purgeMovieFilesV4(
      {
        ...acknowledgement,
        enabled: {
          ...acknowledgement.enabled,
          purge: () => Promise.resolve(false),
        },
      },
      purgeInput,
    );
    expect(await state(f, input.decisionId)).toEqual(after);
  },
  60_000,
);

test.each(["keep", "generation", "renewed_unwatch", "sdk"] as const)(
  "%s protects an eligible quarantined movie and both captions from purge",
  async (change) => {
    const { f, input } = await ready("extended_cut");
    expect(await evaluate(f, f.input, elapsed)).toMatchObject({
      status: "purge",
    });
    const original = await quarantinedBytes(f, input.decisionId);
    const before = await state(f, input.decisionId);
    await applyRetentionProtectionChange(f, change);
    if (change === "renewed_unwatch") {
      f.source.wire.setWatched(false);
      expect(
        await observeRequesterWatch(f.context, f.scope.mediaId, {
          edition: f.scope.edition,
        }),
      ).toEqual({ complete: true, reason: null });
    }
    const context = files(f, elapsed);
    const { expiry, active, wasExpired } = createContentProofExpiryContext(
      context,
      context.movieManagement.execution,
      "Original purge SDK expired after hashing",
      change === "sdk",
    );
    await (change === "sdk"
      ? expect(purgeMovieFilesV4(active, input)).rejects.toBe(expiry)
      : expect(purgeMovieFilesV4(active, input)).rejects.toThrow());
    expect(wasExpired()).toBe(change === "sdk");
    expect(await quarantinedBytes(f, input.decisionId)).toEqual(original);
    const after = await state(f, input.decisionId);
    expect(after.asset).toEqual(before.asset);
    expect(after.pointer).toEqual(before.pointer);
    expect(after.parent).toEqual(before.parent);
    expect(after.publication).toEqual(before.publication);
    expect(after.decision).toEqual(before.decision);
    await assertNoPurgeJournals(f, input.operationId);
  },
  60_000,
);
