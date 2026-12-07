import { graphemePrefix } from "@shepherdjerred/text";
import { splitOwnerRepo } from "./registry-resolver.ts";
import { compareSemver, normalizeVersionString } from "./semver-utils.ts";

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
  if (repo === undefined || path === undefined) return undefined;
  return {
    owner: repo.owner,
    name: repo.name,
    ref: decodeURIComponent(ref),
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
  return path === undefined
    ? undefined
    : {
        owner: repo.owner,
        name: repo.name,
        ref: decodeURIComponent(ref),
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
  entries: readonly { readonly version: string; readonly block: string }[],
  maxChars: number,
  perSectionCap: number,
): {
  readonly text: string;
  readonly matchedVersions: string[];
  readonly truncated: boolean;
} {
  const targetCap = Math.min(
    maxChars,
    Math.max(2000, Math.floor(perSectionCap * 1.5)),
  );
  const parts: string[] = [];
  const matchedVersions: string[] = [];
  let used = 0;
  for (const [index, entry] of entries.entries()) {
    const remaining = maxChars - used - (parts.length === 0 ? 0 : 2);
    if (remaining < 120) break;
    const limit = Math.min(index === 0 ? targetCap : perSectionCap, remaining);
    const piece =
      entry.block.length <= limit
        ? entry.block
        : `${graphemePrefix(entry.block, limit - 1)}…`;
    parts.push(piece);
    matchedVersions.push(entry.version);
    used += (parts.length === 1 ? 0 : 2) + piece.length;
  }
  return { text: parts.join("\n\n"), matchedVersions, truncated: true };
}

export function packSectionsWithinLimit(
  entries: readonly { readonly version: string; readonly block: string }[],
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
  const perSectionCap = Math.floor(
    (maxChars - entries.length * 4) / entries.length,
  );
  if (perSectionCap >= 200)
    return packProportionalSections(entries, maxChars, perSectionCap);
  let text = "";
  const matchedVersions: string[] = [];
  for (const entry of entries) {
    if (text === "") {
      text =
        entry.block.length > maxChars
          ? graphemePrefix(entry.block, maxChars)
          : entry.block;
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
