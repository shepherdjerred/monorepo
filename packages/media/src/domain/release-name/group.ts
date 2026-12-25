/** Words that follow a hyphen in a name without being its group. */
const NOT_A_GROUP =
  /^(?:dl|hd|rip|ray|ma|x|es|sub(?:s|bed)?|dub(?:bed)?|audio|\d{1,2}|(?:19|20)\d{2}|\d{3,4}[pi]|s\d+(?:e\d+)?|e\d+|hen|raw)$/iu;

const TECHNICAL_ENDING =
  /^(?:[xh]?26\d|hevc|avc|av1|aac|ac3|eac3|ddp?|dts|flac|opus|mp3|atmos|hdr|hdr10|sdr|dv|bit|bluray|webrip|webdl|web|remux|eng?|ita|jpn?|multi|dual|subs?|part|complete|batch|mkv|mp4)$/iu;

/**
 * Who made the release: "…-GROUP", "…-GROUP[site]", "(1080p … 5.1 Group)" or
 * "[Group] …"; empty when the name does not say.
 */
export function releaseGroup(name: string): string {
  const file = name.replace(/\.(?:mkv|mp4|avi|m4v|ts)$/iu, "");
  // Anime names lead with their group.
  const lead = /^\[(?<group>[^\]]{1,64})\]/u.exec(file)?.groups?.["group"];
  if (lead !== undefined) return lead;
  const bare = withoutNotes(file);
  return (
    named(/-(?<group>[\p{L}\d]{1,64})$/u, bare) ??
    named(/-(?<group>[\p{L}\d]{1,64})$/u, file) ??
    named(/\[(?<group>[a-z][a-z\d]{1,31})\]$/iu, file) ??
    named(/ - (?<group>[a-z][a-z\d]{1,63})$/iu, bare) ??
    named(/[ -](?<group>[a-z][a-z\d]{1,31})$/iu, technicalBlock(file)) ??
    ""
  );
}

function named(pattern: RegExp, text: string): string | null {
  const group = pattern.exec(text)?.groups?.["group"];
  return group === undefined ||
    NOT_A_GROUP.test(group) ||
    TECHNICAL_ENDING.test(group)
    ? null
    : group;
}

/** Sites and uploaders append their own notes after the group: "…-GROUP[TGx] (Dual Audio)". */
function withoutNotes(file: string): string {
  let rest = (file.split(" |")[0] ?? file).trimEnd();
  for (;;) {
    const close = rest.at(-1);
    const open = close === "]" ? "[" : close === ")" ? "(" : null;
    const start = open === null ? -1 : rest.lastIndexOf(open);
    if (start <= 0) return rest.replace(/[ .…]{1,16}$/u, "");
    rest = rest.slice(0, start).trimEnd();
  }
}

/** "(1080p BluRay x265 5.1 Tigole)" and "… 1080p BluRay x265 5.1 BONE" end with their group. */
function technicalBlock(file: string): string {
  return (
    file
      .split("(")
      .map((part) => part.split(")")[0] ?? "")
      .findLast((part) => /\b\d{3,4}p\b/iu.test(part)) ?? ""
  );
}

/** A corrected release counts higher: PROPER, REPACK2, or an anime "v2". */
export function releaseRevision(text: string): {
  version: number;
  real: number;
} {
  const stated = [
    ...text.matchAll(
      /\b(?:proper|rerip|repack(?<repack>\d)?)\b|(?:\b|(?<=\d))v(?<version>[2-9])\b/giu,
    ),
  ].map(({ groups }) =>
    groups?.["version"] === undefined
      ? Number(groups?.["repack"] ?? 1) + 1
      : Number(groups["version"]),
  );
  return {
    version: Math.max(1, ...stated),
    // "The Real Thing" is a title; "REAL.PROPER" is a correction.
    real: /\breal[-_. ](?:proper|repack|rerip)\b/iu.test(text) ? 1 : 0,
  };
}
