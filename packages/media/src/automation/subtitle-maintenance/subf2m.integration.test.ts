import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { SubtitleSearch } from "#domain/subtitle-maintenance/provider.ts";
import { targetHarness } from "#automation/subtitles/target-fixture.ts";
import { createSubtitleActivities } from "#automation/subtitles.ts";
import {
  subtitleArchive,
  SubtitleCandidateRejectedError,
} from "#automation/subtitle-sources.ts";
import { MediaToolError, runMediaTool } from "#filesystem/media-tools.ts";
import {
  extractSubtitleArchive,
  SubtitleArchiveDefectError,
} from "#filesystem/subtitle-archive.ts";
import { fromSubf2m } from "./subf2m.ts";

const harness = targetHarness();
const release = "Test.Film.2026.1080p.WEB-DL.H264-GROUP";
const candidate = "/subtitles/test-film/english/123";
const button = '<a id="downloadButton" href="/download/test-film">Download</a>';

async function archiveResponse(directory: string) {
  const caption = path.join(directory, `${release}.en.srt`);
  const archive = path.join(directory, "subtitles.zip");
  await writeFile(
    caption,
    "1\n00:00:01,000 --> 00:00:02,000\nNative archive caption\n",
  );
  await runMediaTool("7zz", ["a", "-tzip", archive, caption], {
    maxBytes: 4096,
    timeoutMs: 10_000,
  });
  return new Response(await readFile(archive));
}

async function fixture() {
  const f = await harness.setup();
  await f.queue();
  const inputs = await f.inputs();
  const regular = inputs.find((item) => !item.forced);
  if (regular === undefined) throw new Error("Missing regular caption target");
  const sourceFilename = `${release}.mkv`;
  const input: SubtitleSearch = {
    ...regular,
    sourceFilename,
    assetIdV1: f.asset.id,
    query: "Test Film",
    scoreReferenceV1: {
      schemaVersion: 1,
      kind: "movie",
      title: "Test Film",
      year: 2026,
      season: null,
      episode: null,
      sourceFilename,
      quality: null,
      videoCodec: null,
      audioCodec: null,
      imdbId: null,
      tmdbId: null,
      edition: "default",
    },
  };
  const claims = () =>
    f.db.applicationEvent.count({
      where: {
        kind: "subtitle_download_requested",
        payload: { path: ["operationId"], equals: input.operationId },
      },
    });
  const journal = () =>
    f.db.operation.findUniqueOrThrow({
      where: { id: input.operationId },
      select: { result: true },
    });
  const calls: string[] = [];
  const search = (detail: Response, download: () => Promise<Response>) =>
    fromSubf2m(f.network, input, async (url) => {
      calls.push(url.pathname);
      switch (url.pathname) {
        case "/subtitles/searchbytitle":
          return new Response(
            '<li><div class="title"><a href="/subtitles/test-film">Test Film (2026)</a></div></li>',
          );
        case "/subtitles/test-film/english":
          return new Response(
            `<li class="item"><a class="download icon-download" href="${candidate}"></a><ul class="scrolllist"><li>${release}</li></ul></li>`,
          );
        case candidate:
          return detail;
        case "/download/test-film":
          return download();
        default:
          throw new Error("Unexpected provider route");
      }
    });
  const findRegular = async (subf2m: () => ReturnType<typeof fromSubf2m>) => {
    await f.db.mediaProvider.upsert({
      where: { id: "subf2m" },
      create: { id: "subf2m", enabled: true },
      update: { enabled: true, lastError: null },
    });
    await f.db.providerLease.deleteMany({ where: { providerId: "subf2m" } });
    return createSubtitleActivities(f.network, { subf2m }).findMediaSubtitles({
      operationId: input.operationId,
      assetId: f.asset.id,
      language: input.language,
      forced: false,
      hearingImpaired: "any",
      targetAuthority: regular.targetAuthority,
    });
  };
  return {
    calls,
    claims,
    findRegular,
    input,
    journal,
    search,
    directory: f.directory,
    f,
    targetAuthority: regular.targetAuthority,
  };
}

test("an unavailable subtitle detail page consumes no quota and a later archive fetch has exactly one durable claim", async () => {
  const f = await fixture();
  const before = await f.journal();
  const download = async () => {
    expect(await f.claims()).toBe(1);
    expect(await f.journal()).toMatchObject({
      result: {
        subtitleDownload: { candidateId: candidate, providerId: "subf2m" },
      },
    });
    return archiveResponse(f.directory);
  };
  await expect(
    f.search(new Response(null, { status: 503 }), download),
  ).rejects.toMatchObject({ kind: "unavailable" });
  expect(await f.claims()).toBe(0);
  expect(await f.journal()).toEqual(before);
  const subtitle = await f.search(new Response(button), download);
  expect(subtitle).toMatchObject({
    filename: `${release}.en.srt`,
    actualLanguage: "en",
    forced: null,
  });
  expect(new TextDecoder().decode(subtitle?.bytes)).toContain(
    "Native archive caption",
  );
  expect(await f.claims()).toBe(1);
});

test("an interrupted subf2m GET archive request is retryable unavailable and succeeds on retry", async () => {
  const f = await fixture();
  const download = vi
    .fn<() => Promise<Response>>()
    .mockRejectedValueOnce(new Error("lost archive response"))
    .mockImplementationOnce(() => archiveResponse(f.directory));
  await expect(f.search(new Response(button), download)).rejects.toMatchObject({
    kind: "unavailable",
  });
  const recovered = await f.search(new Response(button), download);
  expect(recovered).toMatchObject({
    filename: `${release}.en.srt`,
    actualLanguage: "en",
  });
  expect(download).toHaveBeenCalledTimes(2);
});

test("a post-claim corrupt subf2m archive settles as a rejected SubtitleAsset without faulting the provider", async () => {
  const f = await fixture();
  const result = await f.findRegular(() =>
    f.search(new Response(button), async () => new Response("not-a-zip")),
  );
  expect(result).toEqual({
    status: "waiting",
    subtitleId: null,
    reason: "subtitle_archive_invalid",
  });
  expect(
    await f.f.db.mediaProvider.findUniqueOrThrow({ where: { id: "subf2m" } }),
  ).toMatchObject({ lastError: null });
  const rejected = await f.f.db.subtitleAsset.findMany({
    where: { assetId: f.f.asset.id, qualityStatus: "rejected" },
  });
  expect(rejected).toHaveLength(1);
  expect(rejected[0]).toMatchObject({
    providerId: "subf2m",
    state: "rejected",
    matchingEvidence: {
      operationId: f.input.operationId,
      reason: "subtitle_archive_invalid",
      candidateId: candidate,
    },
  });
});

test("requester authority is rechecked after resolving the link, before the download claim", async () => {
  const f = await fixture();
  f.input.downloadAuthority = {
    assertActive: vi.fn(),
    authorize: () =>
      f.calls.includes(candidate)
        ? Promise.reject(new Error("withdrawn"))
        : Promise.resolve(),
  };
  await expect(
    f.search(new Response(button), () => archiveResponse(f.directory)),
  ).rejects.toThrow("withdrawn");
  expect(f.calls).not.toContain("/download/test-film");
  expect(await f.claims()).toBe(0);
});

test("archive extraction propagates 7zz unavailability and filesystem errors while classifying archive defects as rejections", async () => {
  const f = await fixture();
  const payload = new Uint8Array([1, 2, 3]);

  for (const reason of ["unavailable", "cancelled"] as const) {
    const error = new MediaToolError("7zz", reason);
    await expect(
      subtitleArchive(payload, f.input, release, {
        extract: (input, options) =>
          extractSubtitleArchive(input, {
            ...options,
            run: () => Promise.reject(error),
          }),
      }),
    ).rejects.toBe(error);
  }

  for (const code of ["ENOSPC", "ENOENT", "EACCES", "EROFS", "EMFILE", "EIO"]) {
    const fsError = Object.assign(new Error(`${code}: temp write failed`), {
      code,
    });
    await expect(
      subtitleArchive(payload, f.input, release, {
        extract: () => Promise.reject(fsError),
      }),
    ).rejects.toBe(fsError);
  }

  await expect(
    subtitleArchive(payload, f.input, release, {
      temporaryRoot: path.join(f.directory, "does-not-exist"),
    }),
  ).rejects.toMatchObject({ code: "ENOENT" });

  await expect(
    subtitleArchive(new Uint8Array(), f.input, release),
  ).rejects.toBeInstanceOf(SubtitleCandidateRejectedError);

  await expect(
    subtitleArchive(payload, f.input, release, {
      extract: () =>
        Promise.reject(
          new SubtitleArchiveDefectError(
            "Encrypted subtitle archives require intervention",
          ),
        ),
    }),
  ).rejects.toMatchObject({
    name: "SubtitleCandidateRejectedError",
    reason: "subtitle_archive_invalid",
  });

  for (const reason of ["failed", "limit"] as const) {
    await expect(
      subtitleArchive(payload, f.input, release, {
        extract: (input, options) =>
          extractSubtitleArchive(input, {
            ...options,
            run: () => Promise.reject(new MediaToolError("7zz", reason)),
          }),
      }),
    ).rejects.toMatchObject({
      name: "SubtitleCandidateRejectedError",
      reason: "subtitle_archive_invalid",
    });
  }
});

test("infrastructure errors during archive extraction propagate without recording a rejected SubtitleAsset", async () => {
  const f = await fixture();
  const enospc = Object.assign(new Error("ENOSPC: no space left on device"), {
    code: "ENOSPC",
  });
  const missingTool = new MediaToolError("7zz", "unavailable");

  for (const infraError of [missingTool, enospc]) {
    await expect(
      f.findRegular(() =>
        subtitleArchive(new Uint8Array([1, 2, 3]), f.input, release, {
          extract: () => Promise.reject(infraError),
        }),
      ),
    ).rejects.toBe(infraError);
  }

  expect(
    await f.f.db.subtitleAsset.count({
      where: { assetId: f.f.asset.id, qualityStatus: "rejected" },
    }),
  ).toBe(0);
  expect(
    await f.f.db.mediaProvider.findUniqueOrThrow({ where: { id: "subf2m" } }),
  ).toMatchObject({ lastError: null });

  const recovered = await f.findRegular(() =>
    f.search(new Response(button), () => archiveResponse(f.directory)),
  );
  expect(recovered.status).toBe("found");
});
