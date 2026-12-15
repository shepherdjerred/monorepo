import { afterAll } from "vitest";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import path from "node:path";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { CredentialCipher } from "#application/security.ts";
import { nativeStorageFixture } from "#automation/native-recovery/test-fixture.ts";
import { mappedPublicationFixture } from "#automation/publication-proof/test-fixture.ts";
import { preparePhysicalPublication } from "#automation/plex-binding/test-fixture.ts";
import { prepareBoundRetention } from "#automation/retention/lifecycle.test-fixture.ts";
import {
  automationTestHarness,
  createAutomationTestContext,
} from "#testing/automation.ts";
import { NativeStoredScopeSchema } from "#shared/native-recovery/lifecycle.ts";
import { nativeReviewPlexFixture } from "#automation/native-recovery/fixtures/plex.ts";
import { PrismaNativeQuarantine } from "#infrastructure/native-quarantine/service.ts";
import { NativeQuarantineContinuationSchema } from "#shared/native-recovery/quarantine.ts";
import { requireStorageAuthority } from "#infrastructure/handoff/storage.ts";
import type { fileFixture } from "#automation/files/test-support.ts";
import { createNativeQuarantineFileActivities } from "./activities.ts";
import { storedWorkerPath } from "#automation/files/paths/locations.ts";
import { seedFixtureReleasedEpisodes } from "#testing/retention-interest.ts";
import { PrismaMediaCommands } from "#infrastructure/commands.ts";

type QuarantineFixtureSource = {
  file: Awaited<ReturnType<typeof fileFixture>>;
  published: Awaited<
    ReturnType<Awaited<ReturnType<typeof fileFixture>>["published"]>
  >;
};

export async function nativeQuarantineFixture(
  db: Database,
  cipher: CredentialCipher,
  beforeQuarantine?: (input: QuarantineFixtureSource) => Promise<void>,
  options: {
    fileFactory?: () => Promise<Awaited<ReturnType<typeof fileFixture>>>;
    quarantine?: (input: QuarantineFixtureSource) => Promise<void>;
  } = {},
) {
  const setup = await nativeStorageFixture(db, cipher, "removed", {
    serverMachineId: "fixture-server",
    fileFactory: async () => {
      const file = await (options.fileFactory?.() ??
        mappedPublicationFixture(db));
      if (
        file.context.pathMapping === undefined ||
        file.context.serverMachineId !== "fixture-server"
      )
        throw new Error(
          "Bound quarantine requires canonical mapping and its trusted server before first publication",
        );
      if (options.quarantine === undefined && file.media.kind === "episode")
        await seedFixtureReleasedEpisodes(db, file.user.id);
      return file;
    },
    publication: preparePhysicalPublication,
    beforeRestore: async ({ file, published, subtitleId, canonicalPath }) => {
      const subtitle = await db.subtitleAsset.findUniqueOrThrow({
        where: { id: subtitleId },
      });
      const subtitlePath = z.string().parse(subtitle.path);
      if (file.context.pathMapping === undefined) {
        await db.libraryAsset.update({
          where: { id: published.entry.assetId },
          data: {
            path: path.join(file.roots.library, published.entry.libraryPath),
          },
        });
        await db.subtitleAsset.update({
          where: { id: subtitleId },
          data: {
            path: path.join(
              file.roots.library,
              path.relative("/data/movies", subtitlePath),
            ),
          },
        });
      }
      const unverifiedPath = path.join(
        file.roots.library,
        published.entry.libraryPath.replace(/\.[^.]+$/u, ".zh-Hans.srt"),
      );
      const unverified =
        "1\n00:00:00,000 --> 00:00:01,000\nUnknown legacy script quality\n";
      await writeFile(unverifiedPath, unverified);
      const unknown = await db.subtitleAsset.create({
        data: {
          assetId: published.entry.assetId,
          state: "installed",
          storageKind: "sidecar",
          qualityStatus: "unverified",
          language: "zh-Hans",
          providerId: "legacy-fixture",
          path: storedWorkerPath(
            file.context,
            published.entry.libraryKind,
            unverifiedPath,
          ),
          checksum: createHash("sha256").update(unverified).digest("hex"),
          videoChecksum: published.entry.checksum,
          videoVersion: 0,
          ownershipEpoch: 0,
          provenance: { exactLegacyBytes: true },
          matchingEvidence: { ownershipOnly: true },
        },
      });
      const inspect = file.context.inspect;
      if (inspect === undefined)
        throw new Error("Quarantine fixture inspector missing");
      file.context.inspect = async (filename) => {
        const probe = await inspect(filename);
        return {
          ...probe,
          streams: [
            ...probe.streams,
            {
              index: 2,
              codec_type: "subtitle",
              codec_name: "subrip",
              tags: { language: "eng" },
              disposition: { forced: 0, hearing_impaired: 0 },
            },
          ],
        };
      };
      await db.subtitleAsset.create({
        data: {
          assetId: published.entry.assetId,
          state: "installed",
          storageKind: "embedded",
          qualityStatus: "rejected",
          language: "en",
          providerId: "embedded",
          streamIndex: 2,
          codec: "subrip",
          forced: false,
          hearingImpaired: false,
          videoChecksum: published.entry.checksum,
          videoVersion: 0,
          ownershipEpoch: 0,
          provenance: { rejection: "synthetic quality rejection retained" },
          matchingEvidence: { rejected: true },
        },
      });
      await beforeQuarantine?.({ file, published });
      if (options.quarantine === undefined) {
        const retained = await prepareBoundRetention(
          file,
          published,
          createAutomationTestContext(db, cipher),
        );
        const result = await retained.quarantine();
        if (result.status !== "quarantined")
          throw new Error(
            `Fixture quarantine failed: ${JSON.stringify(result)}`,
          );
      } else await options.quarantine({ file, published });
      if (file.context.pathMapping === undefined) {
        await db.libraryAsset.update({
          where: { id: published.entry.assetId },
          data: { path: canonicalPath },
        });
        await db.subtitleAsset.update({
          where: { id: subtitleId },
          data: { path: subtitlePath },
        });
        await db.subtitleAsset.update({
          where: { id: unknown.id },
          data: {
            path: `/data/movies/${path.relative(file.roots.library, unverifiedPath)}`,
          },
        });
      }
    },
  });
  setup.prior.context.plex.libraryPage = () =>
    Promise.resolve({ total: 0, items: [] });
  setup.context.files.verifyStorageAuthority = (roots) =>
    requireStorageAuthority(
      db,
      roots.library === setup.file.context.roots.movies.library
        ? "/data/movies"
        : "/data/tv",
      setup.context.workerPodUid,
    );
  const service = new PrismaNativeQuarantine(db);
  const prepared = await service.prepare(
    setup.prior.actor,
    crypto.randomUUID(),
    {
      lifecycleKind: "committed_quarantine",
      restoreOperationId: setup.restore.id,
      recoveryEpoch: setup.runtime.recoveryEpoch,
      runtimeVersion: setup.runtime.version,
      activation: "activate",
      assetIds: [setup.asset.id],
    },
  );
  const planId = z.uuid().parse(prepared.nativeRecoveryId);
  const activities = createNativeQuarantineFileActivities(setup.context);
  const storedPlan = await db.nativeRecoveryPlan.findUniqueOrThrow({
    where: { id: planId },
  });
  const network = await nativeReviewPlexFixture(
    setup.prior.context,
    NativeStoredScopeSchema.parse(storedPlan.scope),
  );
  const observerContext = network.context;
  const prepareInput = {
    planId,
    operationId: z.uuid().parse(prepared.operationId),
  };
  let observedCommand = prepareInput;
  const observe = (input = observedCommand) => network.observe(input);
  const prepare = async () => {
    await observe();
    await activities.prepareNativeQuarantineFiles({
      planId,
      operationId: z.uuid().parse(prepared.operationId),
    });
    return await db.nativeRecoveryPlan.findUniqueOrThrow({
      where: { id: planId },
    });
  };
  const approve = async () => {
    const plan = await prepare();
    const approval = await service.apply(
      setup.prior.actor,
      crypto.randomUUID(),
      planId,
      {
        expectedVersion: plan.version,
        planHash: z.string().parse(plan.planHash),
        recoveryEpoch: setup.runtime.recoveryEpoch,
        runtimeVersion: setup.runtime.version,
        acknowledgePhysicalOwnershipOnly: true,
        acknowledgeRecoveryHolds: true,
        acknowledgeSubtitlePolicies: true,
      },
    );
    observedCommand = {
      planId,
      operationId: z.uuid().parse(approval.operationId),
    };
    return approval;
  };
  const apply = async () => {
    const approval = await approve();
    await observe();
    await activities.applyNativeQuarantineFiles({
      planId,
      operationId: z.uuid().parse(approval.operationId),
    });
    return await db.nativeQuarantineContinuation.findFirstOrThrow({
      where: { receipt: { planId } },
    });
  };
  const positiveRestore = async () => {
    const continuation = await db.nativeQuarantineContinuation.findFirstOrThrow(
      { where: { receipt: { planId } } },
    );
    const descriptor = NativeQuarantineContinuationSchema.parse(
      continuation.descriptor,
    );
    // Current callers own one default-movie request. Renewal must originate in
    // real requester consent, rather than merely making its intent positive.
    if (
      setup.file.media.kind !== "movie" ||
      descriptor.group.mediaIds.length !== 1 ||
      descriptor.group.mediaIds[0] !== setup.file.media.id
    )
      throw new Error(
        "Positive native fixture requires its exact default movie requester",
      );
    const request = await db.mediaRequest.findUniqueOrThrow({
      where: {
        userId_mediaId_edition: {
          userId: setup.file.user.id,
          mediaId: setup.file.media.id,
          edition: "default",
        },
      },
    });
    const intent = await db.mediaIntent.findUniqueOrThrow({
      where: targetWhere(defaultScope(setup.file.media.id)),
    });
    const commands = new PrismaMediaCommands(db, {
      keepDays: 30,
      serverMachineId: observerContext.expectedServerMachineId,
    });
    const requested = await commands.createRequest(
      setup.file.user,
      crypto.randomUUID(),
      {
        mediaId: setup.file.media.id,
        keepingPolicy: request.keepingPolicy,
        subtitleLanguages: request.subtitleLanguages,
        includeSpecials: request.includeSpecials,
        includeFutureEpisodes: request.includeFutureEpisodes,
      },
    );
    const operationId = z.uuid().parse(requested.operationId);
    const operation = await db.operation.findUniqueOrThrow({
      where: { id: operationId },
    });
    if (operation.kind !== "restore_native_quarantine")
      throw new Error(
        "Positive native fixture omitted its actual restore coordinator",
      );
    const input = z
      .object({
        operationId: z.uuid(),
        continuationId: z.uuid(),
        mediaId: z.uuid(),
        generation: z.int(),
      })
      .parse(operation.payload);
    if (input.generation <= intent.generation)
      throw new Error(
        "Positive native fixture did not advance its requester generation",
      );
    return input;
  };
  const bytes = async () => {
    const decision = await db.retentionDecision.findFirstOrThrow({
      where: { mediaId: setup.file.media.id, state: "quarantined" },
    });
    const manifest = z
      .object({ assets: z.array(z.object({ quarantineId: z.uuid() })) })
      .parse(decision.manifest);
    return await readFile(
      path.join(
        setup.file.roots.control,
        "quarantine",
        z.string().parse(manifest.assets[0]?.quarantineId),
      ),
      "utf8",
    );
  };
  return {
    ...setup,
    observerContext,
    wire: network.wire,
    db,
    service,
    prepared,
    prepareInput,
    planId,
    activities,
    observe,
    prepare,
    approve,
    apply,
    positiveRestore,
    bytes,
  };
}

export function nativeQuarantineHarness() {
  const harness = automationTestHarness();
  const directories: string[] = [];
  afterAll(async () => {
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });
  return {
    harness,
    fixture: async () => {
      const f = await nativeQuarantineFixture(
        harness.database(),
        harness.context().cipher,
      );
      directories.push(f.file.directory);
      return f;
    },
  };
}
