import type { SourceUrlPart } from "@shepherdjerred/iris-protocol/messages";
import { normalizeCitationUrl } from "@shepherdjerred/iris-ui/citation-link";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";

const MAX_CHIP_LEN = 40;
const MAX_DRAWER_LEN = 72;
const MAX_SUBTITLE_LEN = 64;
const EXT_RE = /\.(?:html?|php|aspx?|jsp)$/iu;
const S3_RE = /^(?:[a-z0-9-]+\.)?s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/u;
const CLOUD_RE =
  /^(?:storage\.(?:googleapis|cloud\.google)\.com|[a-z0-9-]+\.blob\.core\.windows\.net|(?:[a-z0-9-]+\.)?r2\.cloudflarestorage\.com|(?:files-prod|files|cdn|assets|static|media|storage)\..+)$/u;
const PREFIX_RE =
  /^(?:www|m|mobile|files-prod|files|static|cdn|assets|media|storage)\./u;
const OPAQUE_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|\d{6,})$/iu;
const TOKEN_RE = /^(?:file[-_])?[a-z0-9]{20,}$/iu;
const SHORT_NUM_RE = /^\d{1,5}$/u;

export type DedupedSource = {
  readonly id: string;
  readonly href: string;
  readonly domain: string;
  readonly chipLabel: string;
  readonly drawerLabel: string;
  readonly drawerSubtitle?: string;
};

export type SourceDomainGroup = {
  readonly domain: string;
  readonly items: readonly DedupedSource[];
};

const clip = (s: string, max: number) =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

const pair = (
  chip: string,
  drawer = chip,
  drawerSubtitle?: string,
): {
  readonly chipLabel: string;
  readonly drawerLabel: string;
  readonly drawerSubtitle?: string;
} => ({
  chipLabel: clip(chip, MAX_CHIP_LEN),
  drawerLabel: clip(drawer, MAX_DRAWER_LEN),
  ...(drawerSubtitle === undefined
    ? {}
    : { drawerSubtitle: clip(drawerSubtitle, MAX_SUBTITLE_LEN) }),
});

const isOpaque = (seg: string) =>
  OPAQUE_RE.test(seg) ||
  (TOKEN_RE.test(seg) && /[a-z]/iu.test(seg) && /\d/u.test(seg));

const safeDecode = (seg: string) => {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
};

export function humanizeUrlSlug(rawSegment: string): string {
  const cleaned = rawSegment
    .split("/")
    .map((part) => safeDecode(part).trim().replace(EXT_RE, ""))
    .filter((part) => part !== "")
    .join(" ");
  const spaced = cleaned
    .replaceAll(/[-_]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (spaced === "") return "";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatCleanPath(segs: readonly string[]): string | undefined {
  if (segs.length === 0) return undefined;
  return `/${segs.map((s) => safeDecode(s)).join("/")}`;
}

function normalizeDisplayDomain(rawHost: string): string {
  if (S3_RE.test(rawHost)) return "amazonaws.com";
  if (rawHost.endsWith(".r2.cloudflarestorage.com")) {
    return "cloudflarestorage.com";
  }
  if (rawHost.endsWith(".blob.core.windows.net")) return "windows.net";
  let host = rawHost;
  while (PREFIX_RE.test(host) && host.split(".").length >= 3) {
    host = host.replace(PREFIX_RE, "");
  }
  return host;
}

function extractTail(segs: readonly string[]): string | null {
  const last = segs.at(-1);
  if (last === undefined) return null;
  const decLast = safeDecode(last);
  if (!SHORT_NUM_RE.test(decLast)) return isOpaque(decLast) ? null : decLast;
  const prev = segs.at(-2);
  const decPrev = prev === undefined ? null : safeDecode(prev);
  return decPrev !== null && !isOpaque(decPrev)
    ? `${decPrev}/${decLast}`
    : null;
}

function extractExplicitTitle(
  part: SourceUrlPart,
  domain: string,
): string | null {
  const title = part.title?.trim() ?? "";
  if (title === "") return null;
  if (title.startsWith("http://") || title.startsWith("https://")) return null;
  if (normalizeDisplayDomain(title.toLowerCase()) === domain) return null;
  return title;
}

function formatCloudSourceLabels(
  domain: string,
  tail: string | null,
  cleanPath: string | undefined,
) {
  const humanized = tail === null ? "" : humanizeUrlSlug(tail);
  if (humanized === "") return pair(domain);
  return pair(humanized, humanized, cleanPath);
}

function formatSourceLabels(
  part: SourceUrlPart,
  parsedUrl: URL,
  rawHost: string,
  domain: string,
) {
  const explicitTitle = extractExplicitTitle(part, domain);
  if (explicitTitle !== null) return pair(explicitTitle);

  const segs = parsedUrl.pathname.split("/").filter(Boolean);
  const tail = extractTail(segs);
  const cleanPath = formatCleanPath(segs);
  if (S3_RE.test(rawHost) || CLOUD_RE.test(rawHost)) {
    return formatCloudSourceLabels(domain, tail, cleanPath);
  }
  if (tail === null || segs.length === 0) {
    return pair(domain, domain, cleanPath);
  }
  const humanized = humanizeUrlSlug(tail);
  const label = humanized === "" ? tail : humanized;
  return pair(`${domain} · ${label}`, label, cleanPath);
}

export function groupSourcesByDomain(
  sources: readonly SourceUrlPart[],
): readonly SourceDomainGroup[] {
  const seen = new Set<string>();
  const byDomain = new Map<string, DedupedSource[]>();
  for (const src of sources) {
    const safe = safeHttpsUrl(src.url);
    if (safe === null) continue;
    const href = normalizeCitationUrl(safe);
    if (seen.has(href)) continue;
    seen.add(href);
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      continue;
    }
    const rawHost = parsed.hostname.toLowerCase();
    const domain = normalizeDisplayDomain(rawHost);
    const entry: DedupedSource = {
      id: src.partId,
      href,
      domain,
      ...formatSourceLabels(src, parsed, rawHost, domain),
    };
    const bucket = byDomain.get(domain);
    if (bucket === undefined) byDomain.set(domain, [entry]);
    else bucket.push(entry);
  }
  return [...byDomain.entries()].map(([domain, items]) => ({ domain, items }));
}
