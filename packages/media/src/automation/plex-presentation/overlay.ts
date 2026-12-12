import { Buffer } from "node:buffer";
import sharp from "sharp";
import type {
  Poster,
  Variant,
} from "#integrations/plex-presentation/client.ts";

const resolutions = ["4k", "2160", "1080", "720", "576", "480", "sd"];
const codecs = new Map([
  ["truehd", "TRUEHD"],
  ["dca-ma", "DTS-HD MA"],
  ["dca", "DTS"],
  ["dts", "DTS"],
  ["eac3", "DD+"],
  ["ac3", "DD"],
  ["flac", "FLAC"],
  ["aac", "AAC"],
  ["opus", "OPUS"],
  ["mp3", "MP3"],
]);
type Rating = "audienceRating" | "rating" | "userRating";

function resolutionLabel(media: Variant[]) {
  const resolution = resolutions.find((r) =>
    media.some((m) => m.videoResolution === r),
  );
  if (resolution === undefined) return;
  if (resolution === "4k" || resolution === "2160") return "4K";
  return resolution === "sd" ? "SD" : resolution + "p";
}

function streamLabels(media: Variant[]) {
  const streams = media.flatMap(
    (m) => m.Part?.flatMap((p) => p.Stream ?? []) ?? [],
  );
  const video = streams.filter((s) => s.streamType === 1);
  const dv = video.some(
    (s) =>
      s.DOVIPresent === true ||
      /Dolby Vision|\bDoVi\b/iu.test(s.displayTitle ?? ""),
  );
  const hdr = video.some(
    (s) =>
      s.colorTrc === "smpte2084" ||
      s.colorTrc === "arib-std-b67" ||
      /\bHDR/iu.test(s.displayTitle ?? ""),
  );
  const atmos = streams.some(
    (s) => s.streamType === 2 && /\bAtmos\b/iu.test(s.displayTitle ?? ""),
  );
  const codec = [...codecs].find(([key]) =>
    media.some((m) => m.audioCodec === key),
  )?.[1];
  return [
    dv ? "DOLBY VISION" : hdr ? "HDR" : undefined,
    atmos ? "ATMOS" : codec,
  ];
}

/** The household's ratings template currently selects none of the three optional slots. */
export function badges(
  media: Variant[],
  item: Poster,
  ratings: readonly Rating[] = [],
) {
  const scores = ratings.flatMap((key) => {
    const score = item[key];
    return score === undefined ? [] : [score.toFixed(1) + "/10"];
  });
  return [resolutionLabel(media), ...streamLabels(media), ...scores].filter(
    (x) => x !== undefined,
  );
}

function ribbon(labels: string[], width: number) {
  const text = labels.join("   ·   ");
  const fontSize = Math.min(40, Math.floor(1250 / text.length));
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(Math.round(width * 0.081))}" viewBox="0 0 1000 81">
<rect width="1000" height="81" fill="#10101a" fill-opacity=".90"/>
<text x="500" y="54" text-anchor="middle" font-family="DejaVu Sans,sans-serif" font-size="${String(fontSize)}" font-weight="bold" fill="#fff">${text}</text></svg>`);
}

/** Only fixed local glyphs are composited. Provider titles and URLs never reach SVG. */
export async function renderPoster(
  original: Uint8Array,
  media: Variant[],
  item: Poster,
  ratings: readonly Rating[] = [],
) {
  const labels = badges(media, item, ratings);
  if (labels.length === 0) return;
  const source = sharp(original, {
    limitInputPixels: 24_000_000,
    failOn: "error",
  });
  const { width, height, format } = await source.metadata();
  if (!["jpeg", "png"].includes(format) || width < 200 || height < width)
    return;
  const target = Math.min(1200, width);
  const bytes = await source
    .resize({ width: target })
    .composite([{ input: ribbon(labels, target), gravity: "south" }])
    .jpeg({ quality: 94 })
    .toBuffer();
  return new Uint8Array(bytes);
}
