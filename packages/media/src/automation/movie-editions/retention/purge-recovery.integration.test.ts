import { expect, test } from "vitest";
import { access, readFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { queryFixtureDatabase } from "#testing/query-client.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { ManifestSchema } from "#filesystem/operations-types.ts";
import { evaluateMovieRetentionV4 } from "./evaluate.ts";
import { purgeMovieFilesV4 } from "./purge.ts";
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
const elapsed = () => new Date(Date.now() + 8 * 86_400_000);

function invocation(f: Fixture) {
  return retentionFileInvocation(f, elapsed);
}

async function ready() {
  const { f, input, decisionId } = await prepareQuarantineDecision(
    videoHooks.bytes(),
    videoHooks.trackCloser,
  );
  await quarantineRetentionFixture(f, decisionId, elapsed);
  const execution = testPlexBindingExecution();
  const budget = new PublicationAuthorityReadBudget();
  expect(
    await evaluateMovieRetentionV4(
      { ...f.context, now: elapsed, movieManagement: { execution, budget } },
      f.input,
      execution,
    ),
  ).toMatchObject({ status: "purge", decisionId: input.decisionId });
  expect(() => budget.consume(0)).not.toThrow();
  return { f, input };
}

async function databaseState(f: Fixture, decisionId: string) {
  const core = await snapshotRetentionCoreState(f, decisionId, {
    includeCoverage: true,
  });
  return {
    asset: core.asset,
    decision: core.decision,
    pointer: core.pointer,
    parent: core.parent,
    publication: core.publication,
    projection: await f.db.retentionPlexProjection.findUniqueOrThrow({
      where: { decisionId },
    }),
  };
}

function originalFiles(f: Fixture, decisionId: string) {
  return readQuarantinedManifestFiles(f, decisionId);
}

async function assertFilesIntactWithoutPurgeJournals(
  f: Fixture,
  operationId: string,
  files: { source: string; bytes: Buffer }[],
) {
  for (const file of files)
    expect(await readFile(file.source)).toEqual(file.bytes);
  const names = await readdir(
    path.join(f.source.files.roots.movies.control, "journal"),
  );
  expect(
    names.filter((name) => name.startsWith(`${operationId}-purge-`)),
  ).toEqual([]);
}

async function journals(
  f: Fixture,
  original: Awaited<ReturnType<typeof originalFiles>>,
) {
  const literals = [];
  for (const file of original) {
    await expect(access(file.source)).rejects.toMatchObject({ code: "ENOENT" });
    const operationId = `${f.input.operationId}-purge-${file.quarantineId}`;
    const literal = await readFile(
      path.join(
        f.source.files.roots.movies.control,
        "journal",
        `${operationId}.json`,
      ),
      "utf8",
    );
    expect(ManifestSchema.parse(JSON.parse(literal))).toMatchObject({
      operationId,
      kind: "purge",
      source: file.source,
      target: file.source,
      sha256: file.checksum,
      previousSha256: null,
      phase: "complete",
    });
    literals.push(literal);
  }
  return literals;
}

test("a real purge followed by database failure settles the same original journals in a fresh Activity", async () => {
  const { f, input } = await ready();
  const before = await databaseState(f, input.decisionId);
  const original = await originalFiles(f, input.decisionId);
  const failure = new Error(
    "Synthetic terminal database failure after real movie purges",
  );
  let injected = false;
  let firstPurges = 0;
  const db = queryFixtureDatabase(f.db, {
    query: {
      retentionDecision: {
        update({ args, query }) {
          if (args.data.state === "purged") {
            injected = true;
            throw failure;
          }
          return query(args);
        },
      },
    },
  });
  await expect(
    purgeMovieFilesV4(
      {
        ...invocation(f),
        db,
        checkpoint: (phase) => {
          if (phase === "purged") firstPurges++;
          return Promise.resolve();
        },
      },
      input,
    ),
  ).rejects.toBe(failure);
  expect(injected).toBe(true);
  expect(firstPurges).toBe(3);
  expect(await databaseState(f, input.decisionId)).toEqual(before);
  const originalJournals = await journals(f, original);
  expect(originalJournals).toHaveLength(3);
  let repeatedPurges = 0;
  await purgeMovieFilesV4(
    {
      ...invocation(f),
      checkpoint: (phase) => {
        if (phase === "purged") repeatedPurges++;
        return Promise.resolve();
      },
    },
    input,
  );
  expect(repeatedPurges).toBe(0);
  expect(await journals(f, original)).toEqual(originalJournals);
  const after = await databaseState(f, input.decisionId);
  expect(after.asset).toMatchObject({
    state: "purged",
    version: f.asset.version + 2,
  });
  expect(after.decision).toMatchObject({
    state: "purged",
    version: before.decision.version + 1,
    manifest: before.decision.manifest,
    evidence: { purgeOperationId: input.operationId },
  });
  expect(after.parent).toEqual(before.parent);
  expect(after.publication).toEqual(before.publication);
  expect(after.pointer).toEqual(before.pointer);
  expect(after.projection).toEqual(before.projection);
}, 60_000);

test("missing actual quarantine bytes without this purge's own journal cannot authorize any deletion", async () => {
  const { f, input } = await ready();
  const before = await databaseState(f, input.decisionId);
  const original = await originalFiles(f, input.decisionId);
  const video = original[0];
  if (video === undefined) throw new Error("Actual quarantine video missing");
  // Simulate loss of the exact disposable quarantined video, outside this purge's journal.
  await unlink(video.source);
  await expect(purgeMovieFilesV4(invocation(f), input)).rejects.toMatchObject({
    reason: "purge_source_missing_without_journal",
  });
  expect(await databaseState(f, input.decisionId)).toEqual(before);
  await assertFilesIntactWithoutPurgeJournals(
    f,
    input.operationId,
    original.slice(1),
  );
}, 60_000);

test("purge preserves the caller's exhausted original allowance before any syscall", async () => {
  const { f, input } = await ready();
  const before = await databaseState(f, input.decisionId);
  const original = await originalFiles(f, input.decisionId);
  const context = invocation(f);
  const budget = context.movieManagement.budget;
  budget.consume(99);
  await expect(purgeMovieFilesV4(context, input)).rejects.toMatchObject({
    code: "archive_transition_reconciliation_required",
  });
  expect(() => budget.consume(0)).toThrow("100 total queried records");
  expect(await databaseState(f, input.decisionId)).toEqual(before);
  await assertFilesIntactWithoutPurgeJournals(f, input.operationId, original);
}, 60_000);
