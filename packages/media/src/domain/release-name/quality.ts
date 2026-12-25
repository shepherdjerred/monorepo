/**
 * What a release name says about its picture: where it came from, how large it
 * is and how it was made. Words that say nothing about these are ignored, so a
 * name is never unreadable just because it contains a word seen for the first
 * time. The rules are checked against Radarr's and Sonarr's answers for real
 * names in `quality-names.test.ts`.
 */
export type StatedQuality = {
  source:
    | "bluray"
    | "webdl"
    | "webrip"
    | "tv"
    | "dvd"
    | "cam"
    | "telesync"
    | "telecine"
    | "workprint";
  resolution: 0 | 360 | 480 | 540 | 576 | 720 | 1080 | 2160;
  modifier: "none" | "remux" | "brdisk" | "rawhd" | "screener" | "regional";
};

type SourceWord =
  | Exclude<StatedQuality["source"], "tv">
  | "rip"
  | "hdtv"
  | "sdtv"
  | "dvdr"
  | "screener"
  | "regional";

/** Where one of several stated sources stands last in the name, that one is meant. */
const SOURCES: readonly (readonly [SourceWord, RegExp])[] = [
  [
    "bluray",
    /\b(?:m?blu[-_. ]?ray|hd[-_. ]?dvd|bd(?:mux|mv|iso|25|50|66|100)|uhd[-_. ]?bd)\b|\bbd(?:\b(?!$)|(?=\d{3,4}p))/giu,
  ],
  [
    "webdl",
    /\bweb[-_. ]?dl(?:mux)?\b|\b(?:amazon|itunes|netflixu?|web)hd\b/giu,
  ],
  ["webrip", /\bweb[-_. ]?(?:rip|cap|mux)\b/giu],
  ["hdtv", /\b(?:u?hdtv|ahdtv|hdtvrip)\b/giu],
  ["rip", /\b(?:bd|br|uhd[-_. ]?bd)[-_. ]?rip\b/giu],
  ["dvdr", /\b(?:\d?x?m?dvd-?[r59]|dvd[-_. ]?(?:full|r[59]?))\b/giu],
  ["dvd", /\bdvd(?:[-_. ]?rip)?\b(?!-r)/giu],
  ["screener", /\b(?:dvd|bd|web)?[-_. ]?scr(?:eener)?\b/giu],
  ["regional", /\br5\b|\bregional\b/giu],
  ["telesync", /\b(?:ts(?!$)|telesync(?:rip)?|hd[-_. ]?ts(?:rip)?|pdvd)\b/giu],
  ["telecine", /\b(?:tc|telecine|hd[-_. ]?tc)\b/giu],
  ["cam", /\b(?:hd|new|hq)?[-_. ]?cam(?:rip)?\b/giu],
  ["workprint", /\b(?:workprint|wp)\b/giu],
  [
    "sdtv",
    /\b(?:pdtv|sdtv|dsr|ws[-_. ]dsr|dsrip|dvb(?:rip)?|tv[-_. ]?rip|satrip)\b/giu,
  ],
];

const RESOLUTIONS: readonly (readonly [StatedQuality["resolution"], RegExp])[] =
  [
    [2160, /\b(?:2160p|2160\b|3840x\d{4}\b)/iu],
    [
      1080,
      /(?:\b|(?<=\bbd))(?:1080[pi]?|1920x\d{3,4}|1440x1080|1440p|fhd|4kto1080p)\b/iu,
    ],
    [720, /\b(?:720p?|1280x\d{3}|960p|bd720)\b/iu],
    [576, /\b576[pi]?\b/iu],
    [540, /\b540p\b/iu],
    [480, /\b(?:480[pi]?|640x480|848x480)\b/iu],
    [360, /\b360p\b/iu],
  ];

/** An encoder's own marks. */
const ENCODED_PICTURE =
  /\b(?:[xh][-_. ]?26[456]|xvid|divx|av1|10[-_. ]?b(?:its?)?|d3g)(?:\b|$)/iu;
/** Sound a disc rarely carries. */
const ENCODED_SOUND = /\b(?:aac(?:\d\.\d)?|ddpa?(?:\d.*)?|dd\+.*)(?:\b|$)/iu;
/** "BluRay AVC" is how a full disc is written, whatever its sound. */
const UNTOUCHED = /\bblu[-_. ]?ray[-_. ]+(?:avc|vc[-_. ]?1|mvc)\b/iu;
const DISC_VIDEO = /\b(?:avc|vc[-_. ]?1|mvc|mpeg[-_. ]?2)\b/iu;
const DISC =
  /\b(?:bd(?:mv|iso|25|50|66|100)|br[-_. ]?disk|complete[-_. ](?:uhd[-_. ])?blu[-_. ]?ray|full[-_. ]?(?:uhd[-_. ])?blu[-_. ]?ray|blu[-_. ]?ray[-_. ](?:3d[-_. ])?dis[ck]|avchd|iso)\b/iu;

function statedResolution(text: string): StatedQuality["resolution"] {
  let first: { at: number; value: StatedQuality["resolution"] } | null = null;
  for (const [value, pattern] of RESOLUTIONS) {
    const at = text.search(pattern);
    if (at !== -1 && (first === null || at < first.at)) first = { at, value };
  }
  if (first !== null) return first.value;
  // "UHD BluRay 1080p" is a smaller copy of a UHD disc, so these count last.
  return /\b(?:4k|uhd)\b/iu.test(text) ? 2160 : 0;
}

/** A cinema recording stays one, whatever its group or uploader adds to the name. */
const CAMERA: readonly (readonly [SourceWord, RegExp])[] = [
  ["cam", /\b(?:hd|hq|new)[-_. ]?cam(?:rip)?\b|\bcamrip\b/iu],
  ["telesync", /\b(?:pre|p)[-_. ]?dvd(?:rip)?\b/iu],
  // Capitals only: "Cam" is also a name in an episode's title.
  ["cam", /\bCAM\b/u],
  ["telesync", /\bTS\b/u],
  ["telecine", /\bTC\b/u],
];

const SERVICE_BEFORE =
  /\b(?:amzn|nf|dsnp|hmax|max|hulu|atvp|pcok|pmtp|stan|cr|it)[-_. ]$/iu;
const VIDEO_AFTER =
  /^[-_. ]*(?:[xh][-_. ]?26[456]|hevc|avc|av1|ddp?a?\+?[-_. ]?\d|aac|eac3|ac3|10[-_. ]?bits?|hdr|dv|dovi|sdr|proper|repack|real|\d{3,4}p|(?:cr|amzn|nf|dsnp|hulu)\b|[-)\]]|$)/iu;

/** "WEB" alone is a source next to technical words; in "Charlotte's Web" it is not. */
function webWord(text: string): number {
  let last = -1;
  for (const { index } of text.matchAll(/\bweb\b/giu)) {
    const before = text.slice(0, index);
    const after = text.slice(index + 3);
    if (
      !/^[-_. ]?(?:rip|cap|mux)\b/iu.test(after) &&
      (/\b\d{3,4}p\b/iu.test(before) ||
        SERVICE_BEFORE.test(before) ||
        VIDEO_AFTER.test(after))
    )
      last = index;
  }
  return last;
}

function statedSource(text: string): SourceWord | null {
  const camera = CAMERA.find(([, pattern]) => pattern.test(text));
  if (camera !== undefined) return camera[0];
  const web = webWord(text);
  let last: { at: number; value: SourceWord } | null =
    web === -1 ? null : { at: web, value: "webdl" };
  for (const [value, pattern] of SOURCES)
    for (const found of text.matchAll(pattern))
      if (last === null || found.index > last.at)
        last = { at: found.index, value };
  return last?.value ?? null;
}

/** An untouched disc: Blu-ray video in the disc's own format, without a remux or encode. */
function isDisc(
  text: string,
  resolution: StatedQuality["resolution"],
  { film, oneFile }: { film: boolean; oneFile: boolean },
): boolean {
  return (
    // A disc is a folder or an image; one video file was taken from it.
    !oneFile &&
    !/\b(?:bd)?remux\b/iu.test(text) &&
    !ENCODED_PICTURE.test(text) &&
    (UNTOUCHED.test(text) || !ENCODED_SOUND.test(text)) &&
    (DISC.test(text) ||
      // A film cannot be incomplete, so the word means the whole disc; a season can.
      (film && /\bcomplete\b/iu.test(text)) ||
      DISC_VIDEO.test(text) ||
      // Only UHD discs hold HEVC; at 1080p it is somebody's encode.
      (resolution === 2160 && /\bhevc\b/iu.test(text)))
  );
}

type Reading = {
  text: string;
  resolution: StatedQuality["resolution"];
  remux: boolean;
  film: boolean;
  oneFile: boolean;
};

function bluray({
  text,
  resolution,
  remux,
  film,
  oneFile,
}: Reading): StatedQuality {
  const source = "bluray";
  if (isDisc(text, resolution, { film, oneFile }))
    return {
      source,
      resolution: resolution === 0 ? 1080 : resolution,
      modifier: "brdisk",
    };
  if (/\b(?:xvid|divx)\b/iu.test(text))
    return { source, resolution: 480, modifier: "none" };
  if (remux)
    return {
      source,
      resolution: resolution === 2160 ? 2160 : 1080,
      modifier: "remux",
    };
  return {
    source,
    resolution: resolution === 0 ? 720 : resolution,
    modifier: "none",
  };
}

/** Without a stated source a picture ranks as a broadcast, the lowest there is. */
function sourceless({ resolution, remux }: Reading): StatedQuality | null {
  if (resolution === 0) return null;
  return remux && resolution >= 1080
    ? { source: "bluray", resolution, modifier: "remux" }
    : { source: "tv", resolution, modifier: "none" };
}

type Read = (reading: Reading) => StatedQuality | null;
const sized =
  (
    source: StatedQuality["source"],
    modifier: StatedQuality["modifier"] = "none",
  ): Read =>
  // A source without a picture size is an old, small file.
  ({ resolution }) => ({
    source,
    resolution: resolution === 0 ? 480 : resolution,
    modifier,
  });
const fixed =
  (
    source: StatedQuality["source"],
    resolution: StatedQuality["resolution"],
    modifier: StatedQuality["modifier"] = "none",
  ): Read =>
  () => ({ source, resolution, modifier });

const READERS: Record<SourceWord, Read> = {
  bluray,
  rip: sized("bluray"),
  webdl: sized("webdl"),
  webrip: sized("webrip"),
  hdtv: (reading) =>
    /\bmpeg[-_. ]?2\b/iu.test(reading.text)
      ? { source: "tv", resolution: 1080, modifier: "rawhd" }
      : sized("tv")(reading),
  sdtv: sized("tv"),
  dvd: fixed("dvd", 0),
  dvdr: fixed("dvd", 480, "remux"),
  screener: fixed("dvd", 480, "screener"),
  regional: fixed("dvd", 480, "regional"),
  cam: fixed("cam", 0),
  telesync: fixed("telesync", 0),
  telecine: fixed("telecine", 0),
  workprint: fixed("workprint", 0),
};

export function statedQuality(
  value: string,
  release: { film: boolean; oneFile: boolean },
): StatedQuality | null {
  const text = value.replaceAll("_", " ");
  const source = statedSource(text);
  return (source === null ? sourceless : READERS[source])({
    text,
    resolution: statedResolution(text),
    remux: /\b(?:bd|uhd)?[-_. ]?remux\b/iu.test(text),
    ...release,
  });
}
