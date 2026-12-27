import { expect, test } from "vitest";
import { MediaToolError, type MediaProbe } from "#filesystem/media-tools.ts";
import { stageEmbedded } from "#automation/files/embedded.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { fileFixture } from "#automation/files/test-support.ts";

const h = automationTestHarness();

function probeWithSubtitles(): MediaProbe {
  return {
    streams: [
      {
        index: 0,
        codec_type: "video",
        codec_name: "hevc",
        width: 1920,
        height: 1080,
      },
      { index: 1, codec_type: "audio", codec_name: "aac", channels: 2 },
      {
        index: 3,
        codec_type: "subtitle",
        codec_name: "ass",
        disposition: { forced: 0, hearing_impaired: 0 },
        tags: { language: "eng", title: "Full Subtitles" },
      },
      {
        index: 4,
        codec_type: "subtitle",
        codec_name: "subrip",
        disposition: { forced: 1, hearing_impaired: 0 },
        tags: { language: "eng", title: "Signs & Songs" },
      },
    ],
    format: {
      duration: "1440.0",
      size: "600000000",
      format_name: "matroska,webm",
    },
  };
}

test("oversized or failing embedded subtitle extraction skips that stream without aborting video import", async () => {
  const db = h.database();
  const files = await fileFixture(db);
  await db.mediaRequest.update({
    where: { id: files.request.id },
    data: { subtitleLanguages: ["en"] },
  });

  const result = await stageEmbedded({
    context: files.context,
    kind: "movies",
    source: "/tmp/unused.mkv",
    probe: probeWithSubtitles(),
    mediaIds: [files.media.id],
    assetId: crypto.randomUUID(),
    extract: ({ streamIndex }) => {
      if (streamIndex === 3) {
        return Promise.reject(new MediaToolError("ffmpeg", "limit"));
      }
      return Promise.resolve({
        format: "srt",
        bytes: new TextEncoder().encode(
          "1\n00:00:01,000 --> 00:00:03,000\nHello world\n",
        ),
      });
    },
  });

  expect(result.rejectedStreams).toEqual([3]);
  expect(result.subtitles).toHaveLength(1);
  expect(result.subtitles[0]?.streamIndex).toBe(4);
});

test("workflow cancellation and missing ffmpeg tool errors still propagate", async () => {
  const db = h.database();
  const files = await fileFixture(db);
  await db.mediaRequest.update({
    where: { id: files.request.id },
    data: { subtitleLanguages: ["en"] },
  });

  for (const reason of ["cancelled", "unavailable"] as const) {
    await expect(
      stageEmbedded({
        context: files.context,
        kind: "movies",
        source: "/tmp/unused.mkv",
        probe: probeWithSubtitles(),
        mediaIds: [files.media.id],
        assetId: crypto.randomUUID(),
        extract: () => Promise.reject(new MediaToolError("ffmpeg", reason)),
      }),
    ).rejects.toThrow(MediaToolError);
  }
});
