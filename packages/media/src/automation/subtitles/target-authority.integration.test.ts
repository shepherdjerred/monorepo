import { expect, test } from "vitest";
import { createSubtitleActivities } from "#automation/subtitles.ts";
import {
  claimSubtitleDownload,
  fromOpenSubtitles,
  fromAssrt,
} from "#automation/subtitle-sources.ts";
import { IntegrationError } from "#integrations/http.ts";
import {
  hasUnresolvedSubtitleClaim,
  hasUnsettledQuotaClaim,
} from "./claims.ts";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { regularDialogueCovered } from "#domain/subtitle-speech.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { MediaRequestCommands } from "#infrastructure/request-commands.ts";
import { createSweepActivities } from "#automation/sweeps.ts";
import type { SubtitlePolicyTargetSchema } from "#shared/subtitle-policy.ts";
import { targetHarness, subtitleTransport } from "./target-fixture.ts";
import {
  currentSubtitleWork,
  SubtitleWorkSchema,
  subtitleTargetsReady,
} from "./authority.ts";

const harness = targetHarness();

function recordPolicyTargets(
  f: Awaited<ReturnType<typeof harness.setup>>,
  targets: z.infer<typeof SubtitlePolicyTargetSchema>[],
) {
  return f.db.mediaSubtitlePolicyVersion.create({
    data: {
      mediaId: f.media.id,
      actorId: f.user.id,
      version: 1,
      source: { fixture: true },
      rules: { schemaVersion: 1, protectedReasons: [], targets },
    },
  });
}

test("an ordinary language-only request queues ASSRT and installs proven Simplified Chinese without inventing forced or HI flags", async () => {
  const f = await harness.setup();
  await recordPolicyTargets(f, []);
  await f.db.mediaRequest.update({
    where: { id: f.request.id },
    data: { subtitleLanguages: ["zh-Hans"] },
  });
  const { transport, calls } = await harness.assrt(f.db, "mixed");
  expect(await f.queue()).toBe(1);
  const operation = await f.db.operation.findFirstOrThrow({
    where: { kind: "acquire_subtitles", targetId: f.asset.id },
  });
  const parsed = SubtitleWorkSchema.extend({
    operationId: z.string(),
    assetId: z.string(),
  }).parse(operation.payload);
  expect(parsed.forced).toBeUndefined();
  expect(operation.idempotencyKey).toContain(":zh-Hans:any:any:");
  const input = {
    operationId: parsed.operationId,
    assetId: parsed.assetId,
    language: parsed.language,
    ...(parsed.targetAuthority === undefined
      ? {}
      : { targetAuthority: parsed.targetAuthority }),
  };
  const found = await createSubtitleActivities(f.network, {
    assrt: (context, search) => fromAssrt(context, search, transport),
  }).findMediaSubtitles(input);
  expect(found.status).toBe("found");
  expect(
    await createMediaFileActivities(f.context).installMediaSubtitles({
      operationId: input.operationId,
      subtitleId: found.subtitleId ?? "missing",
    }),
  ).toEqual({ status: "installed" });
  const installed = await f.db.subtitleAsset.findUniqueOrThrow({
    where: { id: found.subtitleId ?? "missing" },
  });
  expect(installed).toMatchObject({
    state: "installed",
    qualityStatus: "accepted",
    forced: null,
    hearingImpaired: null,
  });
  const installedPath = workerFilePath(
    f.context,
    z.string().parse(installed.path),
  );
  const installedBytes = await readFile(installedPath);
  expect(
    subtitleTargetsReady(await currentSubtitleWork(f.db, f.asset.id)),
  ).toBe(true);
  expect(calls).toEqual([
    "/v1/user/quota",
    "/v1/sub/search",
    "/v1/sub/detail",
    "/v1/sub/detail",
    "/fixture",
  ]);
  await f.db.mediaSubtitlePolicyVersion.create({
    data: {
      mediaId: f.media.id,
      actorId: f.user.id,
      version: 2,
      source: { fixture: true },
      rules: {
        schemaVersion: 1,
        protectedReasons: [],
        targets: [
          {
            sourceItemId: 1,
            language: "zh-Hans",
            audioLanguage: "zh",
            forced: false,
            hearingImpaired: "any",
            audio: "any",
          },
        ],
      },
    },
  });
  expect(await f.queue()).toBe(1);
  const work = await currentSubtitleWork(f.db, f.asset.id);
  expect(subtitleTargetsReady(work)).toBe(false);
  const exact = await f.db.operation.findFirstOrThrow({
    where: {
      kind: "acquire_subtitles",
      targetId: f.asset.id,
      id: { not: operation.id },
    },
  });
  expect(exact.idempotencyKey).toContain(":zh-Hans:regular:any:");
  await f.db.providerLease.updateMany({
    where: { providerId: "assrt" },
    data: { nextAllowedAt: new Date(0) },
  });
  const count = calls.length;
  const regular = await createSubtitleActivities(f.network, {
    assrt: (context, search) => fromAssrt(context, search, transport),
  }).findMediaSubtitles({
    operationId: exact.id,
    assetId: f.asset.id,
    language: "zh-Hans",
    forced: false,
    hearingImpaired: "any",
    targetAuthority: work.authority,
  });
  expect(regular.status).toBe("found");
  expect(regular.subtitleId).not.toBe(installed.id);
  expect(calls.length).toBeGreaterThan(count);
  expect(calls.slice(count)).toContain("/fixture");
  expect(
    await f.db.subtitleAsset.findUniqueOrThrow({
      where: { id: regular.subtitleId ?? "missing" },
    }),
  ).toMatchObject({
    state: "validated",
    forced: null,
    hearingImpaired: null,
    matchingEvidence: {
      targetAuthority: work.authority,
      regularDialogueRequiredV1: true,
    },
  });
  expect(
    subtitleTargetsReady(await currentSubtitleWork(f.db, f.asset.id)),
  ).toBe(false);
  expect(
    await f.db.subtitleAsset.findUniqueOrThrow({ where: { id: installed.id } }),
  ).toEqual(installed);
  expect(await readFile(installedPath)).toEqual(installedBytes);
}, 15_000);

test("regular Simplified Chinese becomes ready only after real speech proof and Files installation", async () => {
  const f = await harness.setup({ speechVideo: true });
  const videoBytes = await readFile(workerFilePath(f.context, f.asset.path));
  expect(videoBytes).toEqual(
    Buffer.from(z.instanceof(Uint8Array).parse(f.videoBytes)),
  );
  expect(createHash("sha256").update(videoBytes).digest("hex")).toBe(
    f.asset.checksum,
  );
  await recordPolicyTargets(f, [
    {
      sourceItemId: 1,
      language: "zh-Hans",
      audioLanguage: "zh",
      forced: false,
      hearingImpaired: "any",
      audio: "any",
    },
  ]);
  const provider = await harness.assrt(f.db);
  expect(await f.queue()).toBe(1);
  const [input] = await f.inputs();
  if (input === undefined) throw new Error("No regular Chinese target");
  const work = await currentSubtitleWork(f.db, f.asset.id);
  const found = await createSubtitleActivities(f.network, {
    assrt: (context, search) => fromAssrt(context, search, provider.transport),
  }).findMediaSubtitles(input);
  expect(found.status).toBe("found");
  const subtitleId = z.uuid().parse(found.subtitleId);
  const before = await f.db.subtitleAsset.findUniqueOrThrow({
    where: { id: subtitleId },
  });
  expect(before).toMatchObject({
    state: "validated",
    forced: null,
    hearingImpaired: null,
    matchingEvidence: {
      targetAuthority: work.authority,
      regularDialogueRequiredV1: true,
    },
  });
  expect(
    subtitleTargetsReady(await currentSubtitleWork(f.db, f.asset.id)),
  ).toBe(false);
  const files = createMediaFileActivities(f.context);
  await files.prepareSubtitleSpeechV1({
    subtitleId,
    operationId: input.operationId,
  });
  const measured = await f.db.subtitleAsset.findUniqueOrThrow({
    where: { id: subtitleId },
  });
  const evidence = z
    .record(z.string(), z.json())
    .parse(measured.matchingEvidence);
  expect(
    regularDialogueCovered(
      evidence["regularDialogueV1"],
      f.asset.checksum,
      measured.checksum,
    ),
  ).toBe(true);
  expect(evidence["timingAlignedV1"]).toMatchObject({
    videoChecksum: f.asset.checksum,
    subtitleChecksum: measured.checksum,
    engine: "ffsubsync-0.5.1",
    goldenSectionRequested: true,
    fixFrameRate: false,
  });
  expect(measured).toMatchObject({
    state: "validated",
    qualityStatus: "accepted",
    forced: null,
    hearingImpaired: null,
  });
  expect(
    subtitleTargetsReady(await currentSubtitleWork(f.db, f.asset.id)),
  ).toBe(false);
  expect(
    await files.installMediaSubtitles({
      subtitleId,
      operationId: input.operationId,
    }),
  ).toEqual({ status: "installed" });
  const installed = await f.db.subtitleAsset.findUniqueOrThrow({
    where: { id: subtitleId },
  });
  expect(installed).toMatchObject({
    state: "installed",
    forced: null,
    hearingImpaired: null,
    checksum: measured.checksum,
    matchingEvidence: evidence,
  });
  expect(
    await readFile(workerFilePath(f.context, z.string().parse(installed.path))),
  ).toEqual(Buffer.from(z.instanceof(Uint8Array).parse(measured.content)));
  expect(
    subtitleTargetsReady(await currentSubtitleWork(f.db, f.asset.id)),
  ).toBe(true);
  expect(provider.calls).toContain("/fixture");
});

test.each([
  { forced: true, hearingImpaired: "any" as const },
  { forced: false, hearingImpaired: "required" as const },
])(
  "ASSRT preserves unsupported exact constraints $forced/$hearingImpaired before provider calls",
  async (target) => {
    const f = await harness.setup();
    const provider = await harness.assrt(f.db);
    await recordPolicyTargets(f, [
      {
        sourceItemId: 1,
        language: "zh-Hans",
        audioLanguage: "zh",
        audio: "any",
        ...target,
      },
    ]);
    expect(await f.queue()).toBe(1);
    const [input] = await f.inputs();
    if (input === undefined) throw new Error("No exact Chinese target");
    expect(
      await createSubtitleActivities(f.network, {
        assrt: (context, search) =>
          fromAssrt(context, search, provider.transport),
      }).findMediaSubtitles(input),
    ).toMatchObject({ status: "waiting", reason: "unsupported-target" });
    expect(provider.calls).toEqual([]);
    expect(
      subtitleTargetsReady(await currentSubtitleWork(f.db, f.asset.id)),
    ).toBe(false);
  },
);

test("audio exemptions omit targets while unknown required audio remains visible protection", async () => {
  const f = await harness.setup();
  const rules = {
    schemaVersion: 1,
    protectedReasons: [],
    targets: [
      {
        sourceItemId: 1,
        language: "en",
        audioLanguage: "en",
        forced: false,
        hearingImpaired: "any",
        audio: "exclude_matching",
      },
    ],
  };
  await f.db.mediaSubtitlePolicyVersion.create({
    data: {
      mediaId: f.media.id,
      actorId: f.user.id,
      version: 1,
      source: { fixture: true },
      rules,
    },
  });
  await f.db.libraryAsset.update({
    where: { id: f.asset.id },
    data: { properties: { audioLanguages: ["en"] } },
  });
  expect(await f.queue()).toBe(0);
  expect(await currentSubtitleWork(f.db, f.asset.id)).toMatchObject({
    targets: [],
    protectedReasons: [],
  });
  await f.db.libraryAsset.update({
    where: { id: f.asset.id },
    data: { properties: {} },
  });
  expect(await f.queue()).toBe(0);
  expect(await currentSubtitleWork(f.db, f.asset.id)).toMatchObject({
    protectedReasons: ["subtitle_audio_evidence_unknown"],
  });
  expect(
    await f.db.applicationEvent.count({
      where: { kind: "subtitle_target_protected" },
    }),
  ).toBe(1);
});

test("hearing-impaired required metadata cannot be replaced by ordinary captions", async () => {
  const f = await harness.setup();
  await recordPolicyTargets(f, [
    {
      sourceItemId: 1,
      language: "en",
      audioLanguage: "en",
      forced: false,
      hearingImpaired: "required",
      audio: "any",
    },
  ]);
  await f.queue();
  const [input] = await f.inputs();
  if (input === undefined) throw new Error("No target");
  const provider = subtitleTransport();
  expect(
    await createSubtitleActivities(f.network, {
      opensubtitles: (context, search) =>
        fromOpenSubtitles(context, search, provider.transport),
    }).findMediaSubtitles(input),
  ).toMatchObject({ status: "waiting" });
  expect(
    provider.calls
      .find((call) => call.path.endsWith("/subtitles"))
      ?.query.get("hearing_impaired"),
  ).toBe("only");
  expect(provider.calls.some((call) => call.path.endsWith("/download"))).toBe(
    false,
  );
});

test("a real new request skips stale staged evidence, acquires a current candidate and reuses installed quality without rewriting history", async () => {
  const f = await harness.setup();
  await f.queue();
  const oldInputs = await f.inputs();
  const oldInput = oldInputs.find((input) => !input.forced);
  if (oldInput === undefined) throw new Error("No regular target");
  const provider = subtitleTransport();
  const network = createSubtitleActivities(f.network, {
    opensubtitles: (context, input) =>
      fromOpenSubtitles(context, input, provider.transport),
  });
  const files = createMediaFileActivities(f.context);
  const old = await network.findMediaSubtitles(oldInput);
  expect(old.status).toBe("found");
  const oldRow = await f.db.subtitleAsset.findUniqueOrThrow({
    where: { id: old.subtitleId ?? "missing" },
  });
  await f.db.plexIdentityMapping.update({
    where: { userId: f.user.id },
    data: {
      userId: f.user.id,
      serverMachineId: "fixture",
      kind: "account",
      permittedSectionIds: ["1"],
      permittedMediaKinds: ["movie"],
      verifiedAt: new Date(),
    },
  });
  const commands = new MediaRequestCommands(f.db, {
    keepDays: 30,
    serverMachineId: "fixture",
  });
  const request = () =>
    commands.createRequest(f.user, crypto.randomUUID(), {
      mediaId: f.media.id,
      subtitleLanguages: ["en"],
      includeSpecials: false,
    });
  await request();
  const freshInputs = await f.inputs();
  const freshInput = freshInputs.find(
    (input) =>
      !input.forced && input.targetAuthority !== oldInput.targetAuthority,
  );
  if (freshInput === undefined)
    throw new Error("New request did not enqueue current target");
  await f.db.providerLease.updateMany({
    where: { providerId: "opensubtitles" },
    data: { nextAllowedAt: new Date(0) },
  });
  const fresh = await network.findMediaSubtitles(freshInput);
  expect(fresh.status).toBe("found");
  expect(fresh.subtitleId).not.toBe(old.subtitleId);
  expect(
    await files.installMediaSubtitles({
      operationId: oldInput.operationId,
      subtitleId: oldRow.id,
    }),
  ).toEqual({ status: "obsolete" });
  expect(
    await files.installMediaSubtitles({
      operationId: freshInput.operationId,
      subtitleId: fresh.subtitleId ?? "missing",
    }),
  ).toEqual({ status: "installed" });
  expect(
    await f.db.subtitleAsset.findUniqueOrThrow({ where: { id: oldRow.id } }),
  ).toEqual(oldRow);
  await request();
  // Queue correctly omits the satisfied installed target. An existing operation
  // with a new current authority can still observe its quality without re-download.
  expect(await f.queue()).toBe(0);
  expect(
    provider.calls.filter((call) => call.path.endsWith("/download")),
  ).toHaveLength(2);
});

test.each(["policy", "asset"] as const)(
  "%s changes fence a previously validated candidate before any installation",
  async (change) => {
    const f = await harness.setup();
    await f.queue();
    const [input] = await f.inputs();
    if (input === undefined) throw new Error("No target");
    const provider = subtitleTransport();
    const found = await createSubtitleActivities(f.network, {
      opensubtitles: (context, search) =>
        fromOpenSubtitles(context, search, provider.transport),
    }).findMediaSubtitles(input);
    expect(found.status).toBe("found");
    if (change === "policy")
      await f.db.mediaSubtitlePolicyVersion.create({
        data: {
          mediaId: f.media.id,
          actorId: f.user.id,
          version: 1,
          source: { fixture: true },
          rules: { schemaVersion: 1, protectedReasons: [], targets: [] },
        },
      });
    if (change === "asset")
      await f.db.libraryAsset.update({
        where: { id: f.asset.id },
        data: { version: { increment: 1 } },
      });
    expect(
      await createMediaFileActivities(f.context).installMediaSubtitles({
        operationId: input.operationId,
        subtitleId: found.subtitleId ?? "missing",
      }),
    ).toEqual({ status: "obsolete" });
    expect(
      await f.db.subtitleAsset.findUniqueOrThrow({
        where: { id: found.subtitleId ?? "missing" },
      }),
    ).toMatchObject({ state: "validated", path: null });
  },
);

test("bounded due reconciliation starts missing imported policy targets even when upgrade monitoring is disabled", async () => {
  const f = await harness.setup();
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
    data: { monitoring: false },
  });
  const sweep = createSweepActivities(f.network);
  await sweep.sweepMediaWork({
    kind: "due",
    cursor: null,
    sweepId: crypto.randomUUID(),
  });
  expect(await f.inputs()).toHaveLength(2);
  await sweep.sweepMediaWork({
    kind: "due",
    cursor: null,
    sweepId: crypto.randomUUID(),
  });
  expect(await f.inputs()).toHaveLength(2);
});

test("disabled providers keep a target waiting without consuming quota", async () => {
  const f = await harness.setup();
  await f.queue();
  const [input] = await f.inputs();
  if (input === undefined) throw new Error("No target");
  await f.db.mediaProvider.updateMany({ data: { enabled: false } });
  const provider = subtitleTransport();
  const found = await createSubtitleActivities(f.network, {
    opensubtitles: (context, search) =>
      fromOpenSubtitles(context, search, provider.transport),
  }).findMediaSubtitles(input);
  expect(found.status).toBe("waiting");
  expect(provider.calls).toHaveLength(0);
});

test("post-claim content validation failure settles as a rejected SubtitleAsset instead of wedging in outcome-unknown", async () => {
  const f = await harness.setup();
  await f.queue();
  const inputs = await f.inputs();
  const regular = inputs.find((item) => !item.forced);
  if (regular === undefined) throw new Error("No regular target");
  const bad = subtitleTransport();
  const corruptTransport: typeof bad.transport = async (url, init) => {
    if (url.hostname === "dl.opensubtitles.com")
      return new Response("<html>not a subtitle</html>");
    return bad.transport(url, init);
  };
  const first = await createSubtitleActivities(f.network, {
    opensubtitles: (context, search) =>
      fromOpenSubtitles(context, search, corruptTransport),
  }).findMediaSubtitles(regular);
  expect(first).toEqual({
    status: "waiting",
    subtitleId: null,
    reason: "subtitle_content_requires_review",
  });
  const rejected = await f.db.subtitleAsset.findMany({
    where: { assetId: f.asset.id, qualityStatus: "rejected" },
  });
  expect(rejected).toHaveLength(1);
  expect(rejected[0]).toMatchObject({
    providerId: "opensubtitles",
    language: "en",
    state: "rejected",
    matchingEvidence: {
      operationId: regular.operationId,
      reason: "subtitle_content_requires_review",
      candidateId: "1",
    },
  });
  await f.db.providerLease.updateMany({
    where: { providerId: "opensubtitles" },
    data: { nextAllowedAt: new Date(0) },
  });
  // Settled rejection excludes candidate 1 and does not wedge in subtitle_download_outcome_unknown.
  const retry = await createSubtitleActivities(f.network, {
    opensubtitles: (context, search) =>
      fromOpenSubtitles(context, search, bad.transport),
  }).findMediaSubtitles(regular);
  expect(retry).toEqual({
    status: "waiting",
    subtitleId: null,
    reason: "matching_subtitles_not_found",
  });
});

test("prior candidate A rejection never hides candidate B's unresolved download claim across operations", async () => {
  const f = await harness.setup();
  await f.queue();
  const inputs = await f.inputs();
  const regular = inputs.find((item) => !item.forced);
  if (regular === undefined) throw new Error("No regular target");

  const downloadedFileIds: number[] = [];
  let candidateBOutcome: "unknown" | "ok" = "unknown";
  const twoCandidateTransport = async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/login"))
      return Response.json({ token: "fixture" });
    if (url.pathname.endsWith("/subtitles")) {
      return Response.json({
        total_pages: 1,
        data: [1, 2].map((fileId) => ({
          id: String(fileId),
          attributes: {
            language: "en",
            release: "human",
            ai_translated: false,
            machine_translated: false,
            foreign_parts_only: false,
            hearing_impaired: false,
            files: [
              {
                file_id: fileId,
                file_name: "Test.Film.2026.1080p.WEB-DL.H264-GROUP.en.srt",
              },
            ],
          },
        })),
      });
    }
    if (url.pathname.endsWith("/download")) {
      const body = z
        .object({ file_id: z.number() })
        .parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
      downloadedFileIds.push(body.file_id);
      if (candidateBOutcome === "unknown" && body.file_id === 2)
        throw new IntegrationError("opensubtitles", "outcome-unknown");
      return Response.json({
        link: `https://dl.opensubtitles.com/${String(body.file_id)}.srt`,
        file_name: "Test.Film.2026.1080p.WEB-DL.H264-GROUP.en.srt",
      });
    }
    if (url.hostname === "dl.opensubtitles.com") {
      if (url.pathname === "/1.srt")
        return new Response("<html>corrupt candidate A</html>");
      return new Response(
        "1\n00:00:01,000 --> 00:00:02,000\nValid candidate B\n",
      );
    }
    throw new Error(`Unexpected endpoint: ${url.href}`);
  };

  const activities = createSubtitleActivities(f.network, {
    opensubtitles: (context, search) =>
      fromOpenSubtitles(context, search, twoCandidateTransport),
  });

  // 1. Operation 1 claims candidate A (1), which fails validation and settles as rejected.
  const first = await activities.findMediaSubtitles(regular);
  expect(first).toEqual({
    status: "waiting",
    subtitleId: null,
    reason: "subtitle_content_requires_review",
  });
  expect(downloadedFileIds).toEqual([1]);

  // 2. Later poll on Operation 1 skips excluded candidate A and claims candidate B (2), whose download outcome is unknown.
  await f.db.providerLease.updateMany({
    where: { providerId: "opensubtitles" },
    data: { nextAllowedAt: new Date(0) },
  });
  const second = await activities.findMediaSubtitles(regular);
  expect(second).toEqual({
    status: "blocked",
    subtitleId: null,
    reason: "subtitle_download_outcome_unknown",
  });
  expect(downloadedFileIds).toEqual([1, 2]);

  // 3. Candidate A's rejection must NOT hide candidate B's unresolved claim (by candidate or target).
  expect(
    await hasUnresolvedSubtitleClaim(f.db, f.asset.id, {
      providerId: "opensubtitles",
      candidateId: "2",
    }),
  ).toBe(true);
  expect(
    await hasUnresolvedSubtitleClaim(f.db, f.asset.id, {
      target: { language: "en", forced: false, hearingImpaired: "any" },
    }),
  ).toBe(true);

  // 4. A second operation for the same asset and candidate B MUST see B's claim as unresolved and NOT repeat the download.
  const op2 = await f.db.operation.create({
    data: {
      kind: "acquire_subtitles",
      targetId: f.asset.id,
      payload: {
        assetId: f.asset.id,
        language: "en",
        forced: false,
        hearingImpaired: "any",
        targetAuthority: regular.targetAuthority,
      },
    },
  });
  await f.db.providerLease.updateMany({
    where: { providerId: "opensubtitles" },
    data: { nextAllowedAt: new Date(0) },
  });
  candidateBOutcome = "ok";
  const op2Result = await activities.findMediaSubtitles({
    ...regular,
    operationId: op2.id,
  });
  expect(op2Result).toEqual({
    status: "blocked",
    subtitleId: null,
    reason: "subtitle_download_outcome_unknown",
  });
  expect(downloadedFileIds).toEqual([1, 2]);

  // Direct claim attempt on op2 for candidate B also fails with outcome-unknown.
  await expect(
    claimSubtitleDownload(
      f.network,
      {
        operationId: op2.id,
        sourceFilename: "Test.Film.2026.1080p.WEB-DL.H264-GROUP.mkv",
        query: "Test Film",
        language: "en",
      },
      "opensubtitles",
      "2",
    ),
  ).rejects.toMatchObject({ kind: "outcome-unknown" });
});

test("claim settlement matches provider, candidate, and event identity while preserving legacy accepted rows", async () => {
  const f = await harness.setup();
  const op = await f.db.operation.create({
    data: {
      kind: "acquire_subtitles",
      targetId: f.asset.id,
      payload: {
        assetId: f.asset.id,
        language: "en",
        forced: false,
        hearingImpaired: "any",
      },
      result: {
        subtitleDownload: {
          eventId: "claim-2",
          providerId: "subhd",
          candidateId: "1",
          requestedAt: new Date().toISOString(),
        },
      },
    },
  });

  // Rejection on a different provider with the same candidateId must NOT settle subhd's claim.
  await f.db.subtitleAsset.create({
    data: {
      assetId: f.asset.id,
      language: "en",
      providerId: "opensubtitles",
      provenance: {},
      matchingEvidence: {
        operationId: op.id,
        candidateId: "1",
        claimEventId: "claim-1",
      },
      state: "rejected",
      qualityStatus: "rejected",
      storageKind: "sidecar",
    },
  });
  // Uncorrelated rejection (missing candidateId) on the same provider must NOT settle a candidate claim either.
  await f.db.subtitleAsset.create({
    data: {
      assetId: f.asset.id,
      language: "en",
      providerId: "subhd",
      provenance: {},
      matchingEvidence: { operationId: op.id },
      state: "rejected",
      qualityStatus: "rejected",
      storageKind: "sidecar",
    },
  });
  expect(
    await hasUnresolvedSubtitleClaim(f.db, f.asset.id, {
      providerId: "subhd",
      candidateId: "1",
    }),
  ).toBe(true);
  expect(await hasUnsettledQuotaClaim(f.db, op, "en")).toBe(true);

  // Matching accepted SubtitleAsset settles the exact claim.
  await f.db.subtitleAsset.create({
    data: {
      assetId: f.asset.id,
      language: "en",
      providerId: "subhd",
      provenance: { format: "srt" },
      matchingEvidence: {
        operationId: op.id,
        candidateId: "1",
        claimEventId: "claim-2",
      },
      content: Buffer.from("1\n00:00:01,000 --> 00:00:02,000\nAccepted\n"),
      checksum: "b".repeat(64),
      videoChecksum: f.asset.checksum,
      videoVersion: f.asset.version,
      state: "validated",
      qualityStatus: "accepted",
      storageKind: "sidecar",
    },
  });
  expect(
    await hasUnresolvedSubtitleClaim(f.db, f.asset.id, {
      providerId: "subhd",
      candidateId: "1",
    }),
  ).toBe(false);

  // Legacy accepted SubtitleAsset (without candidateId) still settles its single claim on the same provider.
  const legacyOp = await f.db.operation.create({
    data: {
      kind: "acquire_subtitles",
      targetId: f.asset.id,
      payload: {
        assetId: f.asset.id,
        language: "zh-Hans",
        forced: false,
        hearingImpaired: "any",
      },
      result: {
        subtitleDownload: {
          eventId: "legacy-1",
          providerId: "opensubtitles",
          candidateId: "77",
          requestedAt: new Date().toISOString(),
        },
      },
    },
  });
  await f.db.subtitleAsset.create({
    data: {
      assetId: f.asset.id,
      language: "zh-Hans",
      providerId: "opensubtitles",
      provenance: { format: "srt" },
      matchingEvidence: { operationId: legacyOp.id },
      path: `${f.asset.path}.zh-Hans.srt`,
      checksum: "c".repeat(64),
      videoChecksum: f.asset.checksum,
      videoVersion: f.asset.version,
      state: "installed",
      qualityStatus: "accepted",
      storageKind: "sidecar",
    },
  });
  expect(
    await hasUnresolvedSubtitleClaim(f.db, f.asset.id, {
      providerId: "opensubtitles",
      candidateId: "77",
    }),
  ).toBe(false);
});
