import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { grantTestExclusionProofs } from "#testing/exclusion.ts";
import { prepareMediaRestore } from "#infrastructure/recovery.ts";
import { PrismaNativeRecovery } from "#infrastructure/native-recovery/service.ts";
import { registerNativeRecoveryRoutes } from "#server/native-recovery-routes.ts";
import type { NativeCompensationActivityInput } from "#shared/native-recovery/compensation-runtime.ts";
import { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import {
  nativeCompensationFixture,
  testCompensationExecution,
} from "#automation/native-compensation/test-fixture.ts";
import { reconcileCompensationHousehold } from "#automation/native-compensation/fixtures/household.ts";
import { compensationPublicationContext } from "#automation/native-compensation/fixtures/publication.ts";
import { publishCompensatedMedia } from "#automation/native-compensation/publication.ts";

export function createNativeRecoveryTestApp(
  db: Database,
  getActor: () => MediaActor,
  requestId: string,
) {
  const app = new Hono<{
    Variables: { actor: MediaActor; requestId: string };
  }>();
  app.use("*", async (c, next) => {
    c.set("actor", getActor());
    c.set("requestId", requestId);
    await next();
  });
  app.onError((error, c) =>
    error instanceof MediaError
      ? c.json(
          { error: { code: error.code, message: error.message } },
          error.status,
        )
      : c.json(
          {
            error: { code: "internal", message: "Unexpected fixture failure" },
          },
          500,
        ),
  );
  registerNativeRecoveryRoutes(app, new PrismaNativeRecovery(db));
  return app;
}

export async function prepareRestoredExclusionEpoch(
  db: Database,
  f: {
    prior: { actor: { id: string } };
    context: {
      files: {
        roots: {
          movies: { library: string; control: string };
          tv: { library: string; control: string };
        };
      };
    };
  },
  options: {
    expectedEpoch: number;
    reason: string;
    serverMachineId?: string;
  },
) {
  const recoveryId = crypto.randomUUID();
  await prepareMediaRestore(db, {
    recoveryId,
    expectedEpoch: options.expectedEpoch,
    reason: options.reason,
  });
  for (const proof of await grantTestExclusionProofs(
    db,
    f.prior.actor.id,
    options.serverMachineId,
  )) {
    const roots =
      f.context.files.roots[
        proof.libraryRoot === "/data/movies" ? "movies" : "tv"
      ];
    await writeFile(
      path.join(roots.library, ".plexignore"),
      proof.rootMarkerAfter,
    );
    await writeFile(
      path.join(roots.control, ".plexignore"),
      proof.controlMarkerAfter,
    );
  }
  const restore = await db.operation.findUniqueOrThrow({
    where: { idempotencyKey: `restore-observe:${recoveryId}` },
  });
  const runtime = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  return { recoveryId, restore, runtime };
}

export async function expectBeforeRestoreUnchanged(
  db: Database,
  f: {
    interrupted: { attempt: { id: string } };
    transition: { id: string };
    beforeRestore: { attempt: unknown; transition: unknown };
  },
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

export function compensatedCaptionHarness() {
  const harness = automationTestHarness();
  const directories: string[] = [];
  let current:
    | Awaited<ReturnType<typeof compensatedCaptionFixture>>
    | undefined;
  beforeEach(async () => {
    current = await compensatedCaptionFixture(
      harness.database(),
      harness.context(),
    );
    directories.push(current.f.file.directory);
  });
  afterAll(async () => {
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });
  return {
    harness,
    get: () => {
      if (current === undefined) throw new Error("Compensated fixture missing");
      return current;
    },
  };
}

export function observedCompensationHarness(
  options: { compensateFiles?: boolean } = {},
) {
  const harness = automationTestHarness();
  let fixture:
    | Awaited<ReturnType<typeof nativeCompensationFixture>>
    | undefined;
  let activity: NativeCompensationActivityInput | undefined;
  beforeAll(async () => {
    fixture = await nativeCompensationFixture(
      harness.database(),
      harness.context().cipher,
    );
    await fixture.prepare();
    activity = await fixture.apply();
    await fixture.observe(activity);
    if (options.compensateFiles === true) {
      expect(
        await fixture.activities.compensateNativePublicationFiles(activity),
      ).toEqual({
        status: "compensated",
        reason: null,
      });
    }
  }, 60_000);
  afterAll(async () => {
    if (fixture !== undefined)
      await rm(fixture.file.directory, { recursive: true, force: true });
  });
  return {
    harness,
    fixture: () => {
      if (fixture === undefined)
        throw new Error("Compensation fixture missing");
      return fixture;
    },
    activity: () => {
      if (activity === undefined)
        throw new Error("Compensation activity missing");
      return activity;
    },
  };
}

export async function compensatedCaptionFixture(
  db: Database,
  network: MediaAutomationContext,
  options: Parameters<typeof nativeCompensationFixture>[2] = {},
) {
  const f = await nativeCompensationFixture(db, network.cipher, options);
  try {
    await f.prepare();
    const input = await f.apply();
    await f.observe(input);
    const completed =
      await f.activities.compensateNativePublicationFiles(input);
    if (completed.status !== "compensated")
      throw new Error(
        `Actual compensation protected: ${String(completed.reason)}`,
      );
    await reconcileCompensationHousehold(db, {
      owner: f.prior.actor,
      requester: f.file.user,
      mediaIds: f.published.entry.mediaIds,
      kind: "movie",
      serverMachineId: "server",
    });
    const continuation =
      await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
        where: { id: input.continuationId },
      });
    const published = await publishCompensatedMedia(
      compensationPublicationContext(network, f.observerContext, {
        requests: [],
      }),
      {
        ...input,
        operationId: z
          .uuid()
          .parse(continuation.publicationCoordinatorOperationId),
      },
      testCompensationExecution(),
    );
    if (published.status !== "available")
      throw new Error(
        `Actual compensation publication failed: ${String(published.reason)}`,
      );
    f.file.context.serverMachineId = "server";
    const installed = await installCompensationFixtureCaption(db, network, f, {
      assetId: f.asset.id,
    });
    return { f, input, ...installed, completion: continuation.completion };
  } catch (error) {
    await rm(f.file.directory, { recursive: true, force: true });
    throw error;
  }
}

export async function installCompensationFixtureCaption(
  db: Database,
  network: MediaAutomationContext,
  f: Awaited<ReturnType<typeof nativeCompensationFixture>>,
  options: { assetId: string; language?: "en" | "zh-Hans" },
) {
  const { assetId, language = "en" } = options;
  const asset = await db.libraryAsset.findUniqueOrThrow({
    where: { id: assetId },
  });
  const uploaded = await new PrismaAdminApplication(
    db,
    network.cipher,
  ).uploadSubtitle(f.prior.actor, crypto.randomUUID(), {
    assetId: asset.id,
    expectedAssetVersion: asset.version,
    expectedChecksum: z.string().parse(asset.checksum),
    language,
    filename: "additional.srt",
    description: "Owner verified forced English captions",
    contentBase64: Buffer.from(
      language === "zh-Hans"
        ? "1\n00:00:00,000 --> 00:00:01,000\n这是经过人工校对的简体中文字幕，请认真观看。\n"
        : "1\n00:00:00,000 --> 00:00:01,000\nNew forced English caption\n",
    ).toString("base64"),
    declaredEncoding: "utf8",
    confirmedMatchingVideo: true,
    forced: true,
    hearingImpaired: false,
  });
  const operationId = z.uuid().parse(uploaded.operationId);
  const operation = await db.operation.findUniqueOrThrow({
    where: { id: operationId },
  });
  const { subtitleId } = z
    .object({ subtitleId: z.uuid() })
    .parse(operation.payload);
  await createMediaFileActivities(f.file.context).installMediaSubtitles({
    subtitleId,
    operationId,
  });
  const subtitle = await db.subtitleAsset.findUniqueOrThrow({
    where: { id: subtitleId },
  });
  if (subtitle.state !== "installed")
    throw new Error("Actual additional caption was not installed");
  return { subtitle, operation };
}
