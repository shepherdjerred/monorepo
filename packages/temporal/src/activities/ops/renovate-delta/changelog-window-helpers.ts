import { graphemePrefix } from "@shepherdjerred/text";
import { splitOwnerRepo } from "./registry-resolver.ts";
import {
  compareSemver,
  normalizeVersionString,
  parseSemver,
} from "./semver-utils.ts";

const HEADING_LINE_PATTERN = /^(#{1,3})[ \t]+(\S.*)$/u;
const RST_UNDERLINE_PATTERN = /^([=~-]){3,}\s*$/u;
const HEADING_VERSION_PATTERN =
  /(?:^|[^\d.])(v?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?)(?=$|[\s\])])/iu;

export type BlobCoordinates = {
  readonly owner: string;
  readonly name: string;
  readonly ref: string;
  readonly path: string;
};

export type ParsedSection = {
  readonly version: string;
  readonly level: number;
  readonly heading: string;
  readonly lines: string[];
};

function decodeSegments(segments: readonly string[]): string | undefined {
  if (segments.length === 0) return undefined;
  const decoded: string[] = [];
  for (const seg of segments) {
    try {
      const part = decodeURIComponent(seg);
      if (part === "" || part === "..") return undefined;
      decoded.push(part);
    } catch {
      return undefined;
    }
  }
  return decoded.join("/");
}

export function parseGithubDotComBlob(
  segments: readonly string[],
): BlobCoordinates | undefined {
  const [owner, name, kind, ref, ...rest] = segments;
  if (kind !== "blob" || ref === undefined || ref === "") return undefined;
  const repo = splitOwnerRepo(`${owner ?? ""}/${name ?? ""}`);
  const path = decodeSegments(rest);
  const decodedRef = decodeSegments([ref]);
  if (repo === undefined || path === undefined || decodedRef === undefined) {
    return undefined;
  }
  return {
    owner: repo.owner,
    name: repo.name,
    ref: decodedRef,
    path,
  };
}

export function parseRawGithubBlob(
  segments: readonly string[],
): BlobCoordinates | undefined {
  const [owner, name, third, fourth, fifth, ...rest] = segments;
  const repo = splitOwnerRepo(`${owner ?? ""}/${name ?? ""}`);
  if (repo === undefined || third === undefined) return undefined;
  const isRefsPath =
    third === "refs" &&
    (fourth === "heads" || fourth === "tags") &&
    fifth !== undefined;
  const ref = isRefsPath ? fifth : third;
  const path = decodeSegments(isRefsPath ? rest : segments.slice(3));
  const decodedRef = decodeSegments([ref]);
  return path === undefined || decodedRef === undefined
    ? undefined
    : {
        owner: repo.owner,
        name: repo.name,
        ref: decodedRef,
        path,
      };
}

function parseHeadingLine(
  line: string,
):
  | { readonly level: number; readonly version: string | undefined }
  | undefined {
  const heading = HEADING_LINE_PATTERN.exec(line);
  if (heading?.[1] === undefined || heading[2] === undefined) return undefined;
  return {
    level: heading[1].length,
    version: HEADING_VERSION_PATTERN.exec(heading[2])?.[1],
  };
}

function parseRstHeading(
  line: string,
  nextLine: string,
): ParsedSection | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  const underline = RST_UNDERLINE_PATTERN.exec(nextLine);
  if (underline === null) return undefined;
  const version = HEADING_VERSION_PATTERN.exec(trimmed)?.[1];
  return version === undefined
    ? undefined
    : {
        version,
        level: underline[1] === "=" ? 1 : 2,
        heading: `## ${trimmed}`,
        lines: [],
      };
}

export function parseChangelogSections(markdown: string): ParsedSection[] {
  const sections: ParsedSection[] = [];
  let current: ParsedSection | undefined;
  let inCodeFence = false;
  const lines = markdown.split(/\r?\n/u);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^\s*```/u.test(line)) {
      inCodeFence = !inCodeFence;
      current?.lines.push(line);
      continue;
    }
    if (inCodeFence) {
      current?.lines.push(line);
      continue;
    }
    const rstSection = parseRstHeading(line, lines[i + 1] ?? "");
    if (rstSection !== undefined) {
      current = rstSection;
      sections.push(current);
      i += 1;
      continue;
    }
    const parsedHeading = parseHeadingLine(line);
    if (parsedHeading === undefined) {
      current?.lines.push(line);
      continue;
    }
    if (parsedHeading.version !== undefined) {
      current = {
        version: parsedHeading.version,
        level: parsedHeading.level,
        heading: line.trim(),
        lines: [],
      };
      sections.push(current);
    } else if (current !== undefined && parsedHeading.level <= current.level) {
      current = undefined;
    }
  }
  return sections;
}

export function sameVersion(left: string, right: string): boolean {
  const cmp = compareSemver(left, right);
  if (cmp !== undefined) return cmp === 0;
  const normLeft = normalizeVersionString(left);
  const normRight = normalizeVersionString(right);
  return normLeft !== null && normRight !== null && normLeft === normRight;
}

function packProportionalSections(
  entries: readonly ChangelogBlock[],
  maxChars: number,
  perSectionCap: number,
): {
  readonly text: string;
  readonly matchedVersions: string[];
  readonly truncated: boolean;
} {
  const olderSections = entries.length - 1;
  const targetCap = maxChars - olderSections * (perSectionCap + 2);
  const parts: string[] = [];
  const matchedVersions: string[] = [];
  let used = 0;
  for (const [index, entry] of entries.entries()) {
    const remaining = maxChars - used - (parts.length === 0 ? 0 : 2);
    if (remaining < 120) break;
    const limit = Math.min(index === 0 ? targetCap : perSectionCap, remaining);
    const piece = packSectionExcerpt(entry, limit);
    if (piece === undefined) continue;
    parts.push(piece);
    matchedVersions.push(entry.version);
    used += (parts.length === 1 ? 0 : 2) + piece.length;
  }
  return { text: parts.join("\n\n"), matchedVersions, truncated: true };
}

type ChangelogBlock = {
  readonly version: string;
  readonly block: string;
  readonly bodyStart: number;
};

export function packSectionExcerpt(
  entry: Pick<ChangelogBlock, "block" | "bodyStart">,
  maxChars: number,
): string | undefined {
  if (entry.block.length <= maxChars) return entry.block;
  if (maxChars <= entry.bodyStart + 1) return undefined;
  const prefix = graphemePrefix(entry.block, maxChars - 1);
  if (prefix.slice(entry.bodyStart).trim() === "") return undefined;
  return `${prefix}…`;
}

export function packSectionsWithinLimit(
  entries: readonly ChangelogBlock[],
  maxChars: number,
): {
  readonly text: string;
  readonly matchedVersions: string[];
  readonly truncated: boolean;
} {
  const fullText = entries.map((entry) => entry.block).join("\n\n");
  if (fullText.length <= maxChars) {
    return {
      text: fullText,
      matchedVersions: entries.map((e) => e.version),
      truncated: false,
    };
  }
  const contentBudget = maxChars - (entries.length - 1) * 2;
  const perSectionCap = Math.floor(contentBudget / (entries.length + 0.5));
  if (perSectionCap >= 200)
    return packProportionalSections(entries, maxChars, perSectionCap);
  let text = "";
  const matchedVersions: string[] = [];
  for (const entry of entries) {
    if (text === "") {
      const excerpt = packSectionExcerpt(entry, maxChars);
      if (excerpt === undefined) continue;
      text = excerpt;
      matchedVersions.push(entry.version);
      if (entry.block.length > maxChars) break;
      continue;
    }
    if (text.length + 2 + entry.block.length > maxChars) break;
    text += `\n\n${entry.block}`;
    matchedVersions.push(entry.version);
  }
  return { text, matchedVersions, truncated: true };
}

const DOCKER_VARIANT_SUFFIX =
  /(?:-(?:amd64|arm64|arm64v8|armv7|x86_64|alpine|slim|bookworm|bullseye|trixie|ubuntu|debian|linux))+$/iu;

export function findTargetVersionMention(
  text: string,
  targetVersion: string,
  updateType: string,
): number {
  const trimmed = targetVersion.trim();
  const strippedVariant = trimmed.replace(DOCKER_VARIANT_SUFFIX, "");
  const leadingDotted = /^v?(\d+\.\d+\.\d+(?:\.\d+)?)/iu.exec(
    strippedVariant,
  )?.[1];
  const p = parseSemver(trimmed);
  const mm =
    p !== undefined &&
    (updateType === "major" || updateType === "minor" || p.patch === 0)
      ? `${String(p.major)}.${String(p.minor)}`
      : null;
  const tokens = [
    normalizeVersionString(trimmed),
    trimmed,
    strippedVariant,
    leadingDotted ?? null,
    mm,
  ];
  for (const token of new Set(tokens)) {
    if (token === null || token === "") continue;
    const esc = token.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
    const re = new RegExp(`(?<![0-9.])v?${esc}(?![0-9]|\\.[0-9])`, "iu");
    const m = re.exec(text);
    if (m !== null) return m.index;
  }
  return -1;
}

export function sliceCenteredExcerpt(
  text: string,
  idx: number,
  maxChars: number,
): string {
  if (text.length <= maxChars) return text;
  const maxStart = Math.max(0, text.length - maxChars);
  let start = Math.min(maxStart, Math.max(0, idx - maxChars / 4));
  const nl = start > 0 ? text.indexOf("\n", start) : -1;
  if (nl !== -1 && nl < idx && nl - start < 200) start = nl + 1;
  return text.slice(start, start + maxChars).trim();
}

export function stripJsonCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```") || !trimmed.endsWith("```")) return trimmed;
  const nl = trimmed.indexOf("\n");
  return nl === -1 ? trimmed : trimmed.slice(nl + 1, -3).trim();
}

function clampText(value: unknown, maxChars: number): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${graphemePrefix(trimmed, maxChars - 1).trimEnd()}…`;
}

function clampStringArray(
  value: unknown,
  maxItems: number,
  maxChars: number,
): unknown {
  if (!Array.isArray(value)) return value;
  const items: unknown[] = value;
  const out: unknown[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const clamped = clampText(item, maxChars);
      if (typeof clamped === "string" && clamped !== "") out.push(clamped);
    } else {
      out.push(item);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

function clampCategorizedHighlights(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const items: unknown[] = value;
  const out: unknown[] = [];
  for (const item of items) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const entries = Object.entries(item);
      const textEntry = entries.find(([key]) => key === "text");
      const clampedText = clampText(textEntry?.[1], 300);
      if (clampedText === "") continue;
      out.push({ ...Object.fromEntries(entries), text: clampedText });
    } else {
      out.push(item);
    }
    if (out.length >= 10) break;
  }
  return out;
}

export function clampLlmDeltaPayload(parsed: unknown): unknown {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return parsed;
  }
  const raw = Object.fromEntries(Object.entries(parsed));
  const headline = clampText(raw["headline"], 160);
  return {
    ...raw,
    headline: headline === null || headline === "" ? undefined : headline,
    summary: clampText(raw["summary"], 800),
    breakingChanges: clampStringArray(raw["breakingChanges"], 8, 300),
    migrationNotes:
      raw["migrationNotes"] === null
        ? undefined
        : clampStringArray(raw["migrationNotes"], 6, 300),
    highlights:
      raw["highlights"] === null
        ? undefined
        : clampStringArray(raw["highlights"], 10, 300),
    categorizedHighlights:
      raw["categorizedHighlights"] === null
        ? undefined
        : clampCategorizedHighlights(raw["categorizedHighlights"]),
    repoRelevance: clampText(raw["repoRelevance"], 600),
  };
}
