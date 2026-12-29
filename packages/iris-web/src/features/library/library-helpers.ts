import type { FilePart } from "@shepherdjerred/iris-protocol/messages";

export type LibraryTabId = "chat" | "artifacts";
export type LibraryCategory =
  | "all"
  | "visualizer"
  | "image"
  | "document"
  | "media";
export type LibraryItemCategory = Exclude<LibraryCategory, "all">;
export type LibraryItem = Pick<
  FilePart,
  "partId" | "name" | "mediaType" | "blobRef" | "sizeBytes"
> & {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly sessionKind: "home" | "topic";
  readonly messageId: string;
  readonly filename: string;
  readonly caption: string | null;
  readonly category: LibraryItemCategory;
  readonly hasThumbnail: boolean;
  readonly createdAt: string;
};
export type ArtifactBoard = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly artifactCount: number;
  readonly lastActivityAt: string;
  readonly ownerName: string | null;
  readonly ownerKey: string | null;
  readonly url: string;
};
export type ArtifactItem = {
  readonly id: string;
  readonly boardTitle: string;
  readonly title: string;
  readonly kind: string;
  readonly ownerKey: string;
  readonly versionCount: number;
  readonly openThreadCount: number;
  readonly createdAt: string;
  readonly url: string;
};
export type ItemPublishState = {
  readonly pending: boolean;
  readonly url: string | null;
  readonly error: string | null;
};
export type HumanizedFilename = {
  readonly title: string;
  readonly rawName: string;
};

export const LIBRARY_TABS: readonly (readonly [LibraryTabId, string])[] = [
  ["chat", "Chat Library"],
  ["artifacts", "1p Artifacts"],
];
export const LIBRARY_CATEGORIES: readonly (readonly [
  LibraryCategory,
  string,
])[] = [
  ["all", "All"],
  ["visualizer", "Visualizers"],
  ["image", "Images"],
  ["document", "Docs & Data"],
  ["media", "Media"],
];
export const ARTIFACT_OWNERS: readonly (readonly ["all" | "iris", string])[] = [
  ["all", "All"],
  ["iris", "Published by Iris"],
];
export const LIBRARY_CAT_LABELS: Readonly<Record<LibraryItemCategory, string>> =
  {
    visualizer: "Visualizer",
    image: "Image",
    document: "Doc",
    media: "Media",
  };

const SHORT_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});
const MEDIUM_DATE_FMT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const EXT_RE = /^[a-z0-9]{1,10}$/iu;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const IMESSAGE_UUID_RE =
  /^\d+__[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:[-_]\w+)?$/iu;
const IMESSAGE_HEX_RE = /^\d{6,}__[0-9a-f-]{16,}$/iu;
const LONG_HEX_RE = /^[0-9a-f]{24,}$/iu;
const PURE_DIGITS_RE = /^\d{6,}$/u;
const CAMERA_PHOTO_RE =
  /^(?:(?:IMG|DSC|DSCN|PXL|MVIMG|DCIM|PHOTO)[-_]?E?\d[\w-]*|FULLSIZERENDER(?:[-_]\d+)?)$/iu;
const CAMERA_VIDEO_RE = /^(?:VID|MOV|MVI)[-_]?\d[\w-]*$/iu;
const CAMERA_AUDIO_RE = /^(?:AUD|PTT|REC)[-_]?\d[\w-]*$/iu;
const CAMERA_RECORDING_RE = /^RPREPLAY[-_][\w-]+$/iu;

const PHOTO_EXTS = new Set([
  "heic",
  "heif",
  "jpg",
  "jpeg",
  "dng",
  "cr2",
  "nef",
  "arw",
  "raf",
]);
const IMAGE_EXTS = new Set([
  "png",
  "webp",
  "gif",
  "svg",
  "avif",
  "bmp",
  "tif",
  "tiff",
]);
const VIDEO_EXTS = new Set(["mp4", "mov", "webm", "m4v", "mkv", "avi"]);
const AUDIO_EXTS = new Set([
  "mp3",
  "m4a",
  "wav",
  "ogg",
  "aac",
  "flac",
  "opus",
  "caf",
]);
const DOC_EXTS = new Set([
  "pdf",
  "doc",
  "docx",
  "txt",
  "md",
  "csv",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "rtf",
  "json",
]);

function parseShortDate(createdAt?: string | number | null): string | null {
  if (createdAt === undefined || createdAt === null || createdAt === "") {
    return null;
  }
  const trimmed = typeof createdAt === "string" ? createdAt.trim() : null;
  const dateOnly = trimmed === null ? null : DATE_ONLY_RE.exec(trimmed);
  const date =
    trimmed === null
      ? new Date(createdAt)
      : dateOnly === null
        ? new Date(trimmed)
        : new Date(
            Number(dateOnly[1]),
            Number(dateOnly[2]) - 1,
            Number(dateOnly[3]),
            12,
            0,
            0,
          );
  return Number.isNaN(date.getTime()) ? null : SHORT_DATE_FMT.format(date);
}

function splitBaseAndExt(base: string): {
  readonly stem: string;
  readonly ext: string;
} {
  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot < base.length - 1) {
    const candidate = base.slice(dot + 1);
    if (EXT_RE.test(candidate)) {
      return { stem: base.slice(0, dot), ext: candidate.toLowerCase() };
    }
  }
  return { stem: base, ext: "" };
}

const OPAQUE_STEM_PATTERNS: readonly RegExp[] = [
  UUID_RE,
  IMESSAGE_UUID_RE,
  IMESSAGE_HEX_RE,
  LONG_HEX_RE,
  PURE_DIGITS_RE,
];

const CAMERA_LABEL_RULES: readonly (readonly [RegExp, string])[] = [
  [CAMERA_VIDEO_RE, "Video"],
  [CAMERA_AUDIO_RE, "Audio"],
  [CAMERA_RECORDING_RE, "Recording"],
  [CAMERA_PHOTO_RE, "Photo"],
];

const EXT_LABEL_RULES: readonly (readonly [ReadonlySet<string>, string])[] = [
  [PHOTO_EXTS, "Photo"],
  [IMAGE_EXTS, "Image"],
  [VIDEO_EXTS, "Video"],
  [AUDIO_EXTS, "Audio"],
  [DOC_EXTS, "Document"],
];

function opaqueLabelFor(stem: string, ext: string): string | null {
  const cameraMatch = CAMERA_LABEL_RULES.find(([re]) => re.test(stem));
  if (cameraMatch !== undefined) return cameraMatch[1];
  if (!OPAQUE_STEM_PATTERNS.some((re) => re.test(stem))) return null;
  if (ext === "html" || ext === "htm") return "Visualizer";
  return EXT_LABEL_RULES.find(([exts]) => exts.has(ext))?.[1] ?? "Attachment";
}

function cleanReadableStem(stem: string): string {
  const spaced = stem
    .replaceAll(/[_-]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (spaced === "") return "Attachment";
  if (spaced === spaced.toLowerCase()) {
    return spaced.replaceAll(/\b[a-z]/gu, (ch) => ch.toUpperCase());
  }
  return spaced;
}

export function humanizeLibraryFilename(
  rawName: string,
  createdAt?: string | number | null,
): HumanizedFilename {
  const shortDate = parseShortDate(createdAt);
  const base = rawName.trim().split(/[\\/]/u).at(-1)?.trim() ?? "";
  if (base === "") {
    return {
      title: shortDate === null ? "Attachment" : `Attachment · ${shortDate}`,
      rawName,
    };
  }
  const { stem, ext } = splitBaseAndExt(base);
  const opaqueLabel = opaqueLabelFor(stem, ext);
  if (opaqueLabel !== null) {
    return {
      title: shortDate === null ? opaqueLabel : `${opaqueLabel} · ${shortDate}`,
      rawName,
    };
  }
  const cleanStem = cleanReadableStem(stem);
  return {
    title: ext === "" ? cleanStem : `${cleanStem}.${ext}`,
    rawName,
  };
}

export const libraryDisplayTitle = (i: LibraryItem): string =>
  i.caption ?? humanizeLibraryFilename(i.name, i.createdAt).title;

export const toLibraryFilePart = (i: LibraryItem): FilePart => ({
  type: "file",
  partId: i.partId,
  name: i.name,
  mediaType: i.mediaType,
  blobRef: i.blobRef,
  sizeBytes: i.sizeBytes,
  ...(i.caption === null ? {} : { caption: i.caption }),
});

export const pluralizeLibrary = (count: number, word: string): string =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;

export const formatLibraryDate = (iso: string | null): string =>
  iso === null || iso === ""
    ? "Unknown"
    : MEDIUM_DATE_FMT.format(new Date(iso));

export const formatLibraryBytes = (bytes: number): string =>
  bytes < 1024
    ? `${String(bytes)} B`
    : bytes < 1_048_576
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1_048_576).toFixed(1)} MB`;

export const formatLibraryItemMeta = (item: LibraryItem): string => {
  const session = item.sessionKind === "home" ? "Home" : item.sessionTitle;
  return `${session} · ${formatLibraryBytes(item.sizeBytes)} · ${formatLibraryDate(item.createdAt)}`;
};

export const formatArtifactBoardMeta = (board: ArtifactBoard): string => {
  const owner = board.ownerName ?? board.ownerKey;
  return `${owner === null ? "" : `${owner} · `}${formatLibraryDate(board.lastActivityAt)}`;
};

export const formatArtifactSummary = (item: ArtifactItem): string => {
  const byIris = item.ownerKey === "iris:jobs" ? " · Published by Iris" : "";
  return `${pluralizeLibrary(item.versionCount, "version")} · ${pluralizeLibrary(item.openThreadCount, "open comment")}${byIris}`;
};
