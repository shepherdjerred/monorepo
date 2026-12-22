import type { z } from "zod";
import { AdminProviderIdSchema } from "#shared/admin.ts";
import type {
  ActiveDownloadsResponseSchema,
  InteractiveGrabResponseSchema,
  InteractiveSearchResponseSchema,
  ProviderTestResponseSchema,
} from "#shared/interactive-search/contract.ts";
import { MINUTE, ago, fixtureId } from "#testing/fixture-api/support.ts";
import { FEATURED, episodeId, type ResolvedMedia } from "./titles.ts";

type InteractiveSearch = z.input<typeof InteractiveSearchResponseSchema>;
type InteractiveGrab = z.input<typeof InteractiveGrabResponseSchema>;
type ActiveDownloads = z.input<typeof ActiveDownloadsResponseSchema>;
type ProviderTest = z.input<typeof ProviderTestResponseSchema>;

export function interactiveSearchFixture(
  resolved: ResolvedMedia,
): InteractiveSearch {
  const baseTitle = resolved.item.title.replaceAll(/\s+/gu, ".");
  const year = resolved.item.year ?? 2024;
  return {
    mediaId: resolved.item.id,
    searchedAt: ago(1 * MINUTE),
    providersQueried: ["privatehd", "avistaz", "knaben"],
    providerErrors: [],
    results: [
      {
        candidateId: fixtureId(8, 1001 + resolved.title.index),
        title: `${baseTitle}.${String(year)}.2160p.UHD.BluRay.Remux.HDR10+.TrueHD.7.1.Atmos-FraMeSToR`,
        tracker: "PrivateHD",
        providerId: "privatehd",
        providerName: "PrivateHD",
        providerTier: "preferred",
        quality: "Remux-2160p",
        qualityRank: 4,
        sizeBytes: 64_424_509_440,
        seeders: 48,
        leechers: 4,
        publishDate: ago(180 * MINUTE),
        infoHash: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
        downloadUrl: "https://privatehd.to/torrent/download/fixture-1001",
        trashScore: 3000,
        matchedFormats: [
          { name: "Remux Tier 01", score: 1500 },
          { name: "TrueHD ATMOS", score: 1000 },
          { name: "HDR10+", score: 500 },
        ],
        rejected: false,
        rejectionReasons: [],
        variantMatch: { matched: true, confidence: 0.96, cached: true },
      },
      {
        candidateId: fixtureId(8, 1002 + resolved.title.index),
        title: `${baseTitle}.${String(year)}.2160p.WEB-DL.DDP5.1.DV.HDR.H.265-FLUX`,
        tracker: "AvistaZ",
        providerId: "avistaz",
        providerName: "AvistaZ",
        providerTier: "preferred",
        quality: "WEBDL-2160p",
        qualityRank: 3,
        sizeBytes: 21_474_836_480,
        seeders: 32,
        leechers: 2,
        publishDate: ago(300 * MINUTE),
        infoHash: "b1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6b1b2",
        downloadUrl: "https://avistaz.to/torrent/download/fixture-1002",
        trashScore: 1750,
        matchedFormats: [
          { name: "WEB Tier 01", score: 1250 },
          { name: "DD+ Atmos", score: 500 },
        ],
        rejected: false,
        rejectionReasons: [],
        variantMatch: null,
      },
      {
        candidateId: fixtureId(8, 1003 + resolved.title.index),
        title: `${baseTitle}.${String(year)}.1080p.WEB-DL.DDP5.1.H.264-NTb`,
        tracker: "Knaben",
        providerId: "knaben",
        providerName: "Knaben",
        providerTier: "fallback",
        quality: "WEBDL-1080p",
        qualityRank: 2,
        sizeBytes: 6_442_450_944,
        seeders: 112,
        leechers: 19,
        publishDate: ago(600 * MINUTE),
        infoHash: "c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6c1b2",
        downloadUrl:
          "magnet:?xt=urn:btih:c1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6c1b2",
        trashScore: 800,
        matchedFormats: [{ name: "WEB Tier 01", score: 800 }],
        rejected: false,
        rejectionReasons: [],
        variantMatch: null,
      },
      {
        candidateId: fixtureId(8, 1004 + resolved.title.index),
        title: `${baseTitle}.${String(year)}.720p.HDCAM.x264-GROUP`,
        tracker: "Knaben",
        providerId: "knaben",
        providerName: "Knaben",
        providerTier: "fallback",
        quality: "CAM-720p",
        qualityRank: 0,
        sizeBytes: 1_073_741_824,
        seeders: 8,
        leechers: 15,
        publishDate: ago(900 * MINUTE),
        infoHash: "d1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6d1b2",
        downloadUrl:
          "magnet:?xt=urn:btih:d1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6d1b2",
        trashScore: -10_000,
        matchedFormats: [{ name: "LQ", score: -10_000 }],
        rejected: true,
        rejectionReasons: [
          "resolved_quality_rejected",
          "resolved_score_below_minimum",
        ],
        variantMatch: null,
      },
    ],
  };
}

export function interactiveGrabFixture(mediaIndex: number): InteractiveGrab {
  return {
    ok: true,
    operationId: fixtureId(8, 2000 + mediaIndex),
    upgradeLocked: false,
  };
}

export function activeDownloadsFixture(): ActiveDownloads {
  const episodeTarget = episodeId(FEATURED.series, 1, 3);
  return {
    asOf: ago(1 * MINUTE),
    items: [
      {
        id: fixtureId(8, 3001),
        attemptId: fixtureId(8, 3001),
        torrentId: fixtureId(8, 4001),
        mediaId: FEATURED.movie.id,
        rootMediaId: FEATURED.movie.id,
        title: FEATURED.movie.title,
        mediaKind: "movie",
        releaseTitle:
          "Dune.Part.Two.2024.2160p.UHD.BluRay.Remux.TrueHD.7.1.Atmos-FraMeSToR",
        providerId: "privatehd",
        providerName: "PrivateHD",
        providerTier: "preferred",
        state: "downloading",
        progress: 0.64,
        downloadSpeedBytesPerSec: 42_500_000,
        uploadSpeedBytesPerSec: 4_100_000,
        etaSeconds: 512,
        sizeBytes: 64_424_509_440,
        error: null,
        updatedAt: ago(1 * MINUTE),
      },
      {
        id: fixtureId(8, 3002),
        attemptId: fixtureId(8, 3002),
        torrentId: fixtureId(8, 4002),
        mediaId: episodeTarget,
        rootMediaId: FEATURED.series.id,
        title: `${FEATURED.series.title} · S01E03`,
        mediaKind: "episode",
        releaseTitle:
          "Severance.S01E03.In.Perpetuity.2160p.ATVP.WEB-DL.DDP5.1.Atmos.H.265-FLUX",
        providerId: "avistaz",
        providerName: "AvistaZ",
        providerTier: "preferred",
        state: "seeding",
        progress: 1,
        downloadSpeedBytesPerSec: 0,
        uploadSpeedBytesPerSec: 2_600_000,
        etaSeconds: null,
        sizeBytes: 4_831_838_208,
        error: null,
        updatedAt: ago(15 * MINUTE),
      },
      {
        id: fixtureId(8, 3003),
        attemptId: fixtureId(8, 3003),
        torrentId: null,
        mediaId: FEATURED.series.id,
        rootMediaId: FEATURED.series.id,
        title: FEATURED.series.title,
        mediaKind: "series",
        releaseTitle: "Severance.S01.1080p.WEB-DL.x264-PUBLIC",
        providerId: "knaben",
        providerName: "Knaben",
        providerTier: "fallback",
        state: "failed",
        progress: 0.12,
        downloadSpeedBytesPerSec: null,
        uploadSpeedBytesPerSec: null,
        etaSeconds: null,
        sizeBytes: 12_884_901_888,
        error: "Tracker stalled with 0 active peers",
        updatedAt: ago(45 * MINUTE),
      },
    ],
  };
}

export function providerTestFixture(providerId: string): ProviderTest | null {
  const parsed = AdminProviderIdSchema.safeParse(providerId);
  if (!parsed.success) return null;
  if (parsed.data === "avistaz") {
    return {
      ok: false,
      latencyMs: 215,
      message: "Authentication failed. Check stored credentials.",
    };
  }
  return {
    ok: true,
    latencyMs: 142,
    message: `Connected to ${parsed.data} (18 sample releases).`,
    sampleCount: 18,
  };
}
