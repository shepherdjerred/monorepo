import { sanitizePublicHttpsUrl } from "./http-safety.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const OFFICIAL_DOMAINS = [
  "bun.com",
  "bun.sh",
  "nodejs.org",
  "typescriptlang.org",
  "devblogs.microsoft.com",
  "astro.build",
  "blog.rust-lang.org",
  "go.dev",
  "vite.dev",
  "react.dev",
  "tailscale.com",
  "home-assistant.io",
  "postgresql.org",
  "grafana.com",
  "talos.dev",
  "kubernetes.io",
  "relnotes.k8s.io",
  "nginx.org",
] as const;

const EXCLUDED_HOSTS = new Set([
  "avatars.githubusercontent.com",
  "user-images.githubusercontent.com",
  "private-user-images.githubusercontent.com",
  "camo.githubusercontent.com",
  "img.shields.io",
  "shields.io",
  "badgen.net",
  "badge.fury.io",
  "codecov.io",
  "coveralls.io",
  "opencollective.com",
  "patreon.com",
  "ko-fi.com",
  "buymeacoffee.com",
  "twitter.com",
  "x.com",
  "bsky.app",
  "mastodon.social",
  "discord.gg",
  "discord.com",
  "reddit.com",
  "linkedin.com",
  "youtube.com",
  "youtu.be",
  "facebook.com",
  "instagram.com",
  "slack.com",
  "t.me",
]);

const BINARY_EXTENSION_PATTERN =
  /\.(?:png|jpe?g|gif|svg|webp|ico|zip|tar\.gz|tgz|gz|xz|exe|dmg|deb|rpm|whl|sha256|sig)$/iu;

const GITHUB_EXCLUDED_PATH_PATTERN =
  /^\/(?:sponsors\b|[^/]+\/[^/]+\/(?:pull|issues|commit|commits|compare|actions|runs|workflows|archive|releases\/download)\b)/iu;

const MIGRATION_CONTEXT_PATTERN =
  /migration\s+guide|upgrade\s+guide|upgrading\s+to|breaking\s+changes?\s+guide/iu;
const ANNOUNCEMENT_CONTEXT_PATTERN =
  /blog\s*post|announcement|release\s+notes?|read\s+more|what'?s\s+new|release\s+blog|full\s+post/iu;
const MIGRATION_PATH_PATTERN =
  /\/(?:migration|migrations|upgrade|upgrading)(?=[/.-]|$)/iu;
const ANNOUNCEMENT_PATH_PATTERN =
  /\/(?:blog|releases|release-notes|whats-new|whatsnew|changelog|announcements?)(?=[/.-]|$)/iu;

export type RawExtractedLink = {
  readonly rawUrl: string;
  readonly linkText: string;
  readonly start: number;
  readonly end: number;
};

export type ScoredAnnouncementLink = {
  readonly item: {
    readonly url: string;
    readonly kind: "announcement" | "migration";
    readonly label: string;
  };
  readonly score: number;
};

export type CuratedRule = {
  readonly aliases: readonly string[];
  readonly build: (v: {
    readonly norm: string;
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
  }) => {
    readonly url: string;
    readonly kind: "announcement" | "changelog";
    readonly label: string;
  }[];
};

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^www\./u, "");
}

function isOfficialDomain(host: string, homepageHost?: string): boolean {
  const normalized = normalizeHost(host);
  if (homepageHost !== undefined && normalized === normalizeHost(homepageHost))
    return true;
  return OFFICIAL_DOMAINS.some(
    (domain) => normalized === domain || normalized.endsWith(`.${domain}`),
  );
}

function isExcludedUrl(url: URL): boolean {
  const host = normalizeHost(url.hostname);
  if (
    EXCLUDED_HOSTS.has(host) ||
    EXCLUDED_HOSTS.has(url.hostname.toLowerCase())
  )
    return true;
  if (BINARY_EXTENSION_PATTERN.test(url.pathname)) return true;
  if (host === "github.com") {
    if (GITHUB_EXCLUDED_PATH_PATTERN.test(url.pathname)) return true;
    return url.pathname.split("/").filter(Boolean).length <= 2;
  }
  return false;
}

export function collectRawLinks(text: string): RawExtractedLink[] {
  const found: RawExtractedLink[] = [];
  const markdownRanges: { start: number; end: number }[] = [];

  for (const match of text.matchAll(
    /\[([^\]\n]{1,120})\]\((https:\/\/[^)\s]+)\)/gu,
  )) {
    const start = match.index;
    const end = start + match[0].length;
    markdownRanges.push({ start, end });
    if (match[2] !== undefined) {
      found.push({
        rawUrl: match[2],
        linkText: (match[1] ?? "").trim(),
        start,
        end,
      });
    }
  }

  for (const match of text.matchAll(/https:\/\/[^\s<>"')]+/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    if (
      markdownRanges.some((range) => start >= range.start && start < range.end)
    )
      continue;
    found.push({
      rawUrl: match[0].replace(/[.,;:!?)\]]+$/u, ""),
      linkText: "",
      start,
      end,
    });
  }
  return found;
}

function buildLinkLabel(
  linkText: string,
  kind: "announcement" | "migration",
): string {
  const cleaned = linkText.replaceAll(/[`*_]/gu, "").trim();
  const lower = cleaned.toLowerCase();
  if (
    lower !== "here" &&
    lower !== "link" &&
    cleaned.length >= 4 &&
    cleaned.length <= 80 &&
    !/^https?:\/\//iu.test(cleaned)
  ) {
    return /^[a-z]/u.test(cleaned)
      ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
      : cleaned;
  }
  return kind === "migration" ? "Migration Guide" : "Official Release Notes";
}

function extractLineContext(text: string, start: number, end: number): string {
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const lineEndIndex = text.indexOf("\n", end);
  const lineEnd = lineEndIndex === -1 ? text.length : lineEndIndex;
  return text.slice(
    Math.max(lineStart, start - 100),
    Math.min(lineEnd, end + 100),
  );
}

export function scoreCandidateLink(
  entry: RawExtractedLink,
  text: string,
  homepageHost: string | undefined,
): ScoredAnnouncementLink | undefined {
  const safeUrl = sanitizePublicHttpsUrl(entry.rawUrl);
  if (safeUrl === undefined) return undefined;
  const parsed = new URL(safeUrl);
  if (isExcludedUrl(parsed)) return undefined;

  const surrounding = extractLineContext(text, entry.start, entry.end);
  const context = `${entry.linkText} ${surrounding}`;
  const isMigration =
    MIGRATION_CONTEXT_PATTERN.test(context) ||
    MIGRATION_PATH_PATTERN.test(parsed.pathname);
  const hasAnnouncementContext = ANNOUNCEMENT_CONTEXT_PATTERN.test(context);
  const hasAnnouncementPath = ANNOUNCEMENT_PATH_PATTERN.test(parsed.pathname);

  if (!isMigration && normalizeHost(parsed.hostname) === "github.com")
    return undefined;
  if (!isMigration && !hasAnnouncementContext && !hasAnnouncementPath)
    return undefined;

  const kind: "announcement" | "migration" = isMigration
    ? "migration"
    : "announcement";
  const official = isOfficialDomain(parsed.hostname, homepageHost);
  const score =
    (official ? 4 : 0) +
    (hasAnnouncementContext || isMigration ? 3 : 0) +
    (hasAnnouncementPath ? 2 : 0);
  return {
    score,
    item: { url: safeUrl, kind, label: buildLinkLabel(entry.linkText, kind) },
  };
}

export function candidateIdentifiers(
  candidate: ResolvedRenovateCandidate,
): Set<string> {
  const ids = new Set<string>();
  for (const raw of [candidate.packageName, candidate.lookupName]) {
    if (raw === undefined) continue;
    const lower = raw.trim().toLowerCase();
    ids.add(lower);
    const stripped = lower
      .replace(/^(?:ghcr\.io|docker\.io|registry\.k8s\.io)\//u, "")
      .replace(/^library\//u, "");
    ids.add(stripped);
    const last = stripped.split("/").at(-1);
    if (last !== undefined && last !== "") ids.add(last);
  }
  return ids;
}

export const CURATED_RULES: readonly CuratedRule[] = [
  {
    aliases: ["bun", "oven-sh/bun"],
    build: ({ norm, major, minor, patch }) => [
      {
        url: `https://bun.com/blog/bun-v${norm}`,
        kind: "announcement",
        label: `Bun v${norm} Release Blog`,
      },
      ...(patch === 0
        ? [
            {
              url: `https://bun.com/blog/bun-v${String(major)}.${String(minor)}`,
              kind: "announcement" as const,
              label: `Bun v${String(major)}.${String(minor)} Release Blog`,
            },
          ]
        : []),
    ],
  },
  {
    aliases: ["node", "nodejs", "nodejs/node"],
    build: ({ norm }) => [
      {
        url: `https://nodejs.org/en/blog/release/v${norm}`,
        kind: "announcement",
        label: `Node.js v${norm} Release`,
      },
    ],
  },
  {
    aliases: ["typescript", "microsoft/typescript"],
    build: ({ major, minor }) => [
      {
        url: `https://www.typescriptlang.org/docs/handbook/release-notes/typescript-${String(major)}-${String(minor)}.html`,
        kind: "announcement",
        label: `TypeScript ${String(major)}.${String(minor)} Release Notes`,
      },
    ],
  },
  {
    aliases: ["go", "golang", "golang/go"],
    build: () => [
      {
        url: "https://go.dev/doc/devel/release",
        kind: "changelog",
        label: "Go Release History",
      },
    ],
  },
  {
    aliases: ["tailscale", "tailscale/tailscale"],
    build: () => [
      {
        url: "https://tailscale.com/changelog",
        kind: "announcement",
        label: "Tailscale Changelog",
      },
    ],
  },
  {
    aliases: ["postgres", "postgresql"],
    build: ({ norm }) => [
      {
        url: `https://www.postgresql.org/docs/release/${norm}/`,
        kind: "announcement",
        label: `PostgreSQL ${norm} Release Notes`,
      },
    ],
  },
  {
    aliases: ["astro", "withastro/astro"],
    build: ({ major, minor, patch }) =>
      patch === 0
        ? [
            {
              url: `https://astro.build/blog/astro-${String(major)}${String(minor)}0/`,
              kind: "announcement",
              label: `Astro ${String(major)}.${String(minor)} Release Blog`,
            },
          ]
        : [],
  },
  {
    aliases: ["grafana", "grafana/grafana"],
    build: ({ major, minor }) => [
      {
        url: `https://grafana.com/docs/grafana/v${String(major)}.${String(minor)}/whatsnew/whats-new-in-v${String(major)}-${String(minor)}/`,
        kind: "announcement",
        label: `Grafana v${String(major)}.${String(minor)} What's New`,
      },
    ],
  },
  {
    aliases: ["talos", "siderolabs/talos", "siderolabs/installer"],
    build: ({ major, minor }) => [
      {
        url: `https://www.talos.dev/v${String(major)}.${String(minor)}/introduction/what-is-new/`,
        kind: "announcement",
        label: `Talos v${String(major)}.${String(minor)} What's New`,
      },
    ],
  },
  {
    aliases: ["kubernetes", "kubernetes/kubernetes", "kubelet"],
    build: ({ norm }) => [
      {
        url: `https://relnotes.k8s.io/?releaseVersions=${encodeURIComponent(norm)}`,
        kind: "announcement",
        label: `Kubernetes v${norm} Release Notes`,
      },
    ],
  },
  {
    aliases: ["nginx", "library/nginx", "nginx/docker-nginx"],
    build: () => [
      {
        url: "https://nginx.org/en/CHANGES",
        kind: "changelog",
        label: "Nginx Official Changelog",
      },
    ],
  },
];
