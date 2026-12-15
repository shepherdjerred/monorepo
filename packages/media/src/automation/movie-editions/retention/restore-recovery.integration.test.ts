import { expect, test } from "vitest";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { requestTestMovieV4 } from "#testing/movie-v4.ts";
import { queryFixtureDatabase } from "#testing/query-client.ts";
import { ManifestSchema } from "#filesystem/operations-types.ts";
import { MovieRestoreReceiptEnvelopeV1Schema } from "#shared/movie-editions/restore-v1.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { restoreMovieFilesV4 } from "./restore.ts";
import { movieVideoFixtureHooks } from "#automation/movie-editions/test-support.ts";
import {
  prepareQuarantineDecision,
  quarantineRetentionFixture,
  readQuarantinedManifestFiles,
  retentionFileInvocation,
  snapshotRetentionCoreState,
  type RetentionFixture as Fixture,
} from "./test-support.ts";

const videoHooks = movieVideoFixtureHooks();

function invocation(f: Fixture) {
  return retentionFileInvocation(f);
}

async function ready() {
  const { f, decisionId } = await prepareQuarantineDecision(
    videoHooks.bytes(),
    videoHooks.trackCloser,
  );
  await quarantineRetentionFixture(f, decisionId);
  const request = await requestTestMovieV4(
    f.db,
    f.source.user,
    f.scope.mediaId,
    f.scope.edition,
  );
  expect(
    await f.db.operation.findUniqueOrThrow({
      where: { id: request.input.operationId },
    }),
  ).toMatchObject({ kind: "restore_movie_edition_v4", result: null });
  return { f, input: request.input, decisionId };
}

async function state(f: Fixture, decisionId: string, operationId: string) {
  const core = await snapshotRetentionCoreState(f, decisionId, {
    includeCoverage: true,
    includeHistory: true,
  });
  return {
    asset: core.asset,
    decision: core.decision,
    pointer: core.pointer,
    quarantine: core.parent,
    publication: core.publication,
    command: await f.db.operation.findUniqueOrThrow({
      where: { id: operationId },
    }),
    history: core.history,
    publications: await f.db.mediaPublicationTransition.findMany({
      orderBy: { id: "asc" },
    }),
  };
}

function originalFiles(f: Fixture, decisionId: string) {
  return readQuarantinedManifestFiles(f, decisionId, {
    assertLibraryMissing: true,
  });
}

async function restoredJournals(
  f: Fixture,
  operationId: string,
  original: Awaited<ReturnType<typeof originalFiles>>,
) {
  const literals = [];
  for (const file of original) {
    await expect(access(file.source)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(file.target)).toEqual(file.bytes);
    const id = `${operationId}-restore-${file.quarantineId}`;
    const literal = await readFile(
      path.join(f.source.files.roots.movies.control, "journal", `${id}.json`),
      "utf8",
    );
    expect(ManifestSchema.parse(JSON.parse(literal))).toMatchObject({
      operationId: id,
      kind: "restore",
      phase: "complete",
      source: file.source,
      target: file.target,
      sha256: file.checksum,
      previousSha256: null,
    });
    literals.push(literal);
  }
  return literals;
}

test("all actual restore journals survive a final database failure and a fresh Activity settles those exact effects", async () => {
  const { f, input, decisionId } = await ready();
  const before = await state(f, decisionId, input.operationId);
  const original = await originalFiles(f, decisionId);
  const failure = new Error(
    "Synthetic database failure after actual movie restore journals",
  );
  let injected = false;
  let firstMoves = 0;
  const db = queryFixtureDatabase(f.db, {
    query: {
      retentionDecision: {
        update({ args, query }) {
          if (args.data.state === "restored") {
            injected = true;
            throw failure;
          }
          return query(args);
        },
      },
    },
  });
  await expect(
    restoreMovieFilesV4(
      {
        ...invocation(f),
        db,
        checkpoint: (phase) => {
          if (phase === "move-unlinked") firstMoves++;
          return Promise.resolve();
        },
      },
      input,
    ),
  ).rejects.toBe(failure);
  expect(injected).toBe(true);
  expect(firstMoves).toBe(3);
  expect(await state(f, decisionId, input.operationId)).toEqual(before);
  const literals = await restoredJournals(f, input.operationId, original);
  expect(literals).toHaveLength(3);
  let repeatedMoves = 0;
  const retry = invocation(f);
  await restoreMovieFilesV4(
    {
      ...retry,
      checkpoint: (phase) => {
        if (phase === "move-unlinked") repeatedMoves++;
        return Promise.resolve();
      },
    },
    input,
  );
  expect(repeatedMoves).toBe(0);
  expect(() => retry.movieManagement.budget.consume(0)).not.toThrow();
  expect(await restoredJournals(f, input.operationId, original)).toEqual(
    literals,
  );
  const after = await state(f, decisionId, input.operationId);
  expect(after.asset).toMatchObject({
    state: "published",
    version: f.asset.version + 2,
    plexPublishedAt: before.asset.plexPublishedAt,
    path: before.asset.path,
  });
  for (const subtitle of before.asset.subtitles)
    expect(after.asset.subtitles.find((row) => row.id === subtitle.id)).toEqual(
      subtitle.state === "quarantined"
        ? {
            ...subtitle,
            state: "installed",
            videoVersion: after.asset.version,
            version: subtitle.version + 1,
          }
        : subtitle,
    );
  expect(after.decision).toMatchObject({
    state: "restored",
    manifest: before.decision.manifest,
    version: before.decision.version + 1,
    evidence: { restoreOperationId: input.operationId },
  });
  expect(after.quarantine).toEqual(before.quarantine);
  expect(after.publication).toEqual(before.publication);
  expect(after.pointer).toEqual(before.pointer);
  expect(after.history).toEqual(before.history);
  expect(after.publications).toEqual(before.publications);
  const envelope = MovieRestoreReceiptEnvelopeV1Schema.parse(
    z.object({ movieRestoreReceiptV1: z.unknown() }).parse(after.command.result)
      .movieRestoreReceiptV1,
  );
  expect(envelope.receiptHash).toBe(identityHash(envelope.receipt));
  expect(envelope.receipt).toMatchObject({
    input,
    before: { id: f.asset.id, version: before.asset.version },
    after: { id: f.asset.id, version: after.asset.version },
  });
  expect(envelope.receipt.journals.map((journal) => journal.raw)).toEqual(
    literals,
  );
}, 60_000);

test.each(["allowance", "kind", "scope"] as const)(
  "an invalid restore %s cannot move bytes or invent a physical grant",
  async (change) => {
    const { f, input, decisionId } = await ready();
    const before = await state(f, decisionId, input.operationId);
    const original = await originalFiles(f, decisionId);
    const context = invocation(f);
    const budget = context.movieManagement.budget;
    if (change === "allowance") budget.consume(99);
    const selected =
      change === "kind"
        ? f.input
        : change === "scope"
          ? {
              ...input,
              scope: { ...input.scope, edition: "extended_cut" as const },
            }
          : input;
    const effect = restoreMovieFilesV4(context, selected);
    if (change === "allowance") {
      await expect(effect).rejects.toMatchObject({
        code: "archive_transition_reconciliation_required",
      });
      expect(() => budget.consume(0)).toThrow("100 total queried records");
    } else await expect(effect).rejects.toThrow();
    expect(await state(f, decisionId, input.operationId)).toEqual(before);
    expect(await originalFiles(f, decisionId)).toEqual(original);
    const names = await readdir(
      path.join(f.source.files.roots.movies.control, "journal"),
    );
    expect(
      names.filter((name) => name.startsWith(`${input.operationId}-restore-`)),
    ).toEqual([]);
  },
  60_000,
);
