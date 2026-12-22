import type { QualityGuideKind } from "#shared/quality-guide/contract.ts";
import {
  QualityGuideFormatCatalogSchema,
  type GuideFormatCatalogEntry,
  type QualityGuideFormatCatalog,
} from "#shared/quality-guide/view.ts";
import { GUIDE_PRESETS } from "./contract.ts";
import bundledGuide from "./guide-fixture.json" with { type: "json" };

type BundledFormat = {
  trash_id: string;
  name: string;
  trash_scores?: Record<string, number>;
};

type BundledSource = {
  formats: readonly BundledFormat[];
  profile?: { trash_score_set?: string };
};

const CATEGORY_MATCHERS: readonly [string, RegExp][] = [
  ["HDR / DV", /\b(?:hdr|dv|dolby\s*vision|hlg|pq)\b/iu],
  ["Audio", /\b(?:atmos|truehd|dts|dd\+|ddplus|flac|pcm|audio)\b/iu],
  [
    "Release tiers",
    /\b(?:tier\s*0|remux|bluray|web\s*tier|hd\s*bluray|uhd\s*bluray)\b/iu,
  ],
  [
    "Unwanted",
    /\b(?:lq|br-disk|3d|upscaled|extras|obfuscated|bad\s*dual|no-rlsgroup|mpeg2|av1|x265\s*\(hd\))\b/iu,
  ],
  [
    "Streaming",
    /\b(?:amzn|amazon|nf|netflix|dsnp|disney|atvp|apple|hmax|max|hulu|pmtp|pcok|cr|hidive|ma|movies\s*anywhere)\b/iu,
  ],
  ["Language", /\b(?:language|multi|dual\s*audio|dubbed|uncensored)\b/iu],
  [
    "Video / Codec",
    /\b(?:x265|x264|10bit|imax|repack|hybrid|open\s*matte)\b/iu,
  ],
];

function classifyFormat(name: string, path: string): string {
  const haystack = `${name} ${path}`;
  for (const [category, pattern] of CATEGORY_MATCHERS) {
    if (pattern.test(haystack)) return category;
  }
  return "Other";
}

function buildKindCatalog(kind: QualityGuideKind): GuideFormatCatalogEntry[] {
  const preset = GUIDE_PRESETS[kind];
  const source: BundledSource = bundledGuide.sources[kind];
  const scoreSet = source.profile?.trash_score_set ?? "default";
  const byId = new Map(
    source.formats.map((format) => [format.trash_id, format]),
  );
  return preset.formats
    .map((selected) => {
      const format = byId.get(selected.id);
      const name = format?.name ?? selected.id.slice(0, 8);
      const guideScore =
        format?.trash_scores === undefined
          ? 0
          : (format.trash_scores[scoreSet] ??
            format.trash_scores["default"] ??
            null);
      return {
        trashId: selected.id,
        name,
        category: classifyFormat(name, selected.path),
        defaultScore: selected.score ?? guideScore,
      };
    })
    .sort((left, right) => {
      const byCategory = left.category.localeCompare(right.category);
      return byCategory === 0
        ? left.name.localeCompare(right.name)
        : byCategory;
    });
}

let cached: QualityGuideFormatCatalog | null = null;

/** Human-readable TRaSH custom format catalog for the living-room guide. */
export function qualityGuideFormatCatalog(): QualityGuideFormatCatalog {
  cached ??= QualityGuideFormatCatalogSchema.parse({
    movie: buildKindCatalog("movie"),
    series: buildKindCatalog("series"),
  });
  return cached;
}
