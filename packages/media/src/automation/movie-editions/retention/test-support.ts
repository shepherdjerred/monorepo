import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "vitest";
import { RemovalPlanSchema } from "#automation/files/types.ts";
import { warningHistory } from "#automation/retention/fixtures/elapsed.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";
import { requestTestMovieV4 } from "#testing/movie-v4.ts";
import { createMovieRetentionFixture } from "#testing/movie-workflow/retention-fixture.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";
import { quarantineMovieFilesV4 } from "./quarantine.ts";

export type RetentionFixture = Awaited<
  ReturnType<typeof createMovieRetentionFixture>
>;

export function retentionFileInvocation(f: RetentionFixture, now?: () => Date) {
  const execution = testPublicationExecution();
  return {
    ...f.source.files.context,
    ...(now === undefined ? {} : { now }),
    publicationExecution: () => execution,
    movieManagement: {
      execution,
      budget: new PublicationAuthorityReadBudget(),
    },
  };
}

export async function pinOtherMovieEdition(
  f: RetentionFixture,
  otherEdition: MovieEditionKey,
) {
  await requestTestMovieV4(f.db, f.source.user, f.scope.mediaId, otherEdition);
  await f.db.retentionHold.create({
    data: {
      userId: f.source.user.id,
      mediaId: f.scope.mediaId,
      edition: otherEdition,
      isPin: true,
    },
  });
}

export async function applyRetentionProtectionChange(
  f: RetentionFixture,
  change: "keep" | "generation" | "renewed_unwatch" | "sdk",
) {
  if (change === "keep") {
    await f.db.retentionHold.create({
      data: {
        userId: f.source.user.id,
        mediaId: f.scope.mediaId,
        edition: f.scope.edition,
        until: new Date(Date.now() + 30 * 86_400_000),
      },
    });
  }
  if (change === "generation" || change === "renewed_unwatch") {
    await requestTestMovieV4(
      f.db,
      f.source.user,
      f.scope.mediaId,
      f.scope.edition,
    );
  }
}

export async function prepareQuarantineDecision(
  bytes: Uint8Array,
  trackCloser: (close: () => Promise<void>) => void,
  edition: MovieEditionKey = "directors_cut",
  beforeWarning?: (f: RetentionFixture) => Promise<void>,
) {
  const f = await createMovieRetentionFixture(edition, bytes);
  trackCloser(f.close);
  await beforeWarning?.(f);
  expect(await f.warning()).toMatchObject({ status: "warning" });
  await f.deliverWarning();
  const result = await f.evaluate();
  expect(result.status).toBe("quarantine");
  if (result.decisionId === null)
    throw new Error("Actual retention producer omitted its decision");
  return {
    f,
    decisionId: result.decisionId,
    input: {
      schemaVersion: 4 as const,
      operationId: f.input.operationId,
      decisionId: result.decisionId,
      scope: f.scope,
    },
  };
}

export async function quarantineRetentionFixture(
  f: RetentionFixture,
  decisionId: string,
  now?: () => Date,
) {
  const clock = now ?? f.context.now;
  if (clock === undefined)
    throw new Error("Actual retention fixture omitted policy clock");
  await quarantineMovieFilesV4(retentionFileInvocation(f, clock), {
    schemaVersion: 4,
    operationId: f.input.operationId,
    decisionId,
    scope: f.scope,
  });
}

export async function findRetentionWarningDeliveryCommand(f: RetentionFixture) {
  const delivery = await f.db.notificationDelivery.findFirstOrThrow({
    where: {
      userId: f.source.user.id,
      channel: "email",
      event: { mediaId: f.scope.mediaId, kind: "retention_warning" },
    },
  });
  const command = await f.db.operation.findFirstOrThrow({
    where: { kind: "deliver_notification", targetId: delivery.id },
  });
  return { delivery, command };
}

export async function snapshotRetentionCoreState(
  f: RetentionFixture,
  decisionId: string,
  options: { includeCoverage?: boolean; includeHistory?: boolean } = {},
) {
  const asset = await f.db.libraryAsset.findUniqueOrThrow({
    where: { id: f.asset.id },
    include: {
      subtitles: { orderBy: { id: "asc" } },
      ...(options.includeCoverage === true ? { coverage: true } : {}),
    },
  });
  const decision = await f.db.retentionDecision.findUniqueOrThrow({
    where: { id: decisionId },
  });
  const pointer = await f.db.plexBindingCurrent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: f.scope.mediaId, edition: f.scope.edition },
    },
  });
  const parent = await f.db.operation.findUniqueOrThrow({
    where: { id: f.input.operationId },
  });
  const publication = await f.db.operation.findUniqueOrThrow({
    where: { id: f.publicationOperationId },
  });
  const history =
    options.includeHistory === true
      ? await warningHistory(f.db, decisionId)
      : undefined;
  return { asset, decision, pointer, parent, publication, history };
}

export async function readQuarantinedManifestFiles(
  f: RetentionFixture,
  decisionId: string,
  options: { assertLibraryMissing?: boolean } = {},
) {
  const decision = await f.db.retentionDecision.findUniqueOrThrow({
    where: { id: decisionId },
  });
  const entry = RemovalPlanSchema.parse(decision.manifest).assets[0];
  if (entry === undefined)
    throw new Error("Actual quarantine omitted its manifest");
  expect(entry.sidecars).toHaveLength(2);
  return Promise.all(
    [entry, ...entry.sidecars].map(async (file) => {
      const source = path.join(
        f.source.files.roots.movies.control,
        "quarantine",
        file.quarantineId,
      );
      const target = path.join(
        f.source.files.roots.movies.library,
        file.libraryPath,
      );
      if (options.assertLibraryMissing === true)
        await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
      return { ...file, source, target, bytes: await readFile(source) };
    }),
  );
}

export function createContentProofExpiryContext<
  TExecution extends { assertActive: () => void },
  TContext extends { movieManagement: { execution: TExecution } },
>(context: TContext, execution: TExecution, message: string, enabled: boolean) {
  const expiry = new Error(message);
  let expired = false;
  const guarded = {
    ...execution,
    assertActive: () => {
      execution.assertActive();
      if (expired) throw expiry;
    },
  };
  const active = enabled
    ? {
        ...context,
        publicationExecution: () => guarded,
        movieManagement: { ...context.movieManagement, execution: guarded },
        checkpoint: (phase: string) => {
          if (phase === "content-proof-ready") expired = true;
          return Promise.resolve();
        },
      }
    : context;
  return { expiry, active, wasExpired: () => expired };
}

export async function assertRestoredInstalledSidecars(f: {
  db: PrismaClient;
  asset: { id: string };
}) {
  const asset = await f.db.libraryAsset.findUniqueOrThrow({
    where: { id: f.asset.id },
    include: { subtitles: { orderBy: { id: "asc" } } },
  });
  const installed = asset.subtitles.filter(
    (subtitle) =>
      subtitle.state === "installed" && subtitle.storageKind === "sidecar",
  );
  expect(installed.map((subtitle) => subtitle.language).sort()).toEqual([
    "en",
    "zh-Hans",
  ]);
  return { asset, installed };
}
