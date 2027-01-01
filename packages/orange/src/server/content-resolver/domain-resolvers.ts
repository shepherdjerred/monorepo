import type { z } from "zod";
import type { StoryMirrorLink } from "@shepherdjerred/orange/shared/categories.ts";
import { extractArticleFromHtml } from "./article-extractor.ts";
import {
  GitHubRepoSchema,
  RedditCommentDataSchema,
  RedditListingSchema,
  RedditPostDataSchema,
  WikipediaSummarySchema,
  YouTubeOembedSchema,
} from "./domain-schemas.ts";
import type { SsrfSafeFetchFn as SafeFetchFn } from "@shepherdjerred/errors-config/ssrf";
import { truncateText } from "./truncate.ts";

const GITHUB_RESERVED_OWNERS = new Set([
  "about",
  "enterprise",
  "explore",
  "features",
  "issues",
  "login",
  "marketplace",
  "notifications",
  "orgs",
  "pricing",
  "pulls",
  "search",
  "security",
  "settings",
  "signup",
  "site",
  "sponsors",
  "topics",
]);

const REDDIT_HOSTS = new Set(["reddit.com", "old.reddit.com", "np.reddit.com"]);
const GITHUB_README_MAX_CHARS = 2500;

export type DomainResolutionResult = {
  readonly source: "arxiv" | "github" | "youtube" | "wikipedia" | "reddit";
  readonly canonicalUrl: string;
  readonly extractedTitle: string | null;
  readonly excerpt: string;
  readonly mirrors: readonly StoryMirrorLink[];
};

export function parseJsonSafe(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

function nonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseArxivPaperId(
  rawUrl: string,
): { readonly paperId: string; readonly isPdf: boolean } | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (host !== "arxiv.org" && host !== "export.arxiv.org") return null;
    const match =
      /^\/(pdf|abs|html)\/((?:\d{4}\.\d{4,5}|[a-z-]+\/\d{7})(?:v\d+)?)(?:\.pdf)?\/?$/iu.exec(
        parsed.pathname,
      );
    if (match?.[1] === undefined || match[2] === undefined) return null;
    return { paperId: match[2], isPdf: match[1].toLowerCase() === "pdf" };
  } catch {
    return null;
  }
}

export function buildArxivAbsMirror(paperId: string): StoryMirrorLink {
  return {
    kind: "arxiv_abs",
    label: "arXiv abs",
    url: `https://arxiv.org/abs/${paperId}`,
    sourceCommentId: null,
  };
}

async function resolveArxiv(
  rawUrl: string,
  safeFetch: SafeFetchFn,
): Promise<DomainResolutionResult | null> {
  const parsed = parseArxivPaperId(rawUrl);
  if (parsed === null) return null;
  const absUrl = `https://arxiv.org/abs/${parsed.paperId}`;
  const mirrors = parsed.isPdf ? [buildArxivAbsMirror(parsed.paperId)] : [];

  const res = await safeFetch(absUrl);
  if (!res.ok) return null;
  const extracted = extractArticleFromHtml(res.body, absUrl);
  const titleLine =
    extracted.title === null
      ? ""
      : `arXiv ${parsed.paperId}: ${extracted.title}`;
  const parts = [titleLine, extracted.description ?? "", extracted.text].filter(
    (part) => part.length > 0,
  );
  if (parts.length === 0) return null;

  return {
    source: "arxiv",
    canonicalUrl: absUrl,
    extractedTitle: extracted.title,
    excerpt: parts.join("\n\n"),
    mirrors,
  };
}

function parseGitHubRepoUrl(
  parsed: URL,
): { readonly owner: string; readonly repo: string } | null {
  const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
  if (host !== "github.com") return null;
  const match = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/u.exec(parsed.pathname);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  if (GITHUB_RESERVED_OWNERS.has(match[1].toLowerCase())) return null;
  return { owner: match[1], repo: match[2] };
}

async function resolveGitHub(
  parsed: URL,
  safeFetch: SafeFetchFn,
): Promise<DomainResolutionResult | null> {
  const target = parseGitHubRepoUrl(parsed);
  if (target === null) return null;
  const apiRes = await safeFetch(
    `https://api.github.com/repos/${target.owner}/${target.repo}`,
    { headers: { Accept: "application/json" } },
  );
  if (!apiRes.ok) return null;
  const repoParsed = GitHubRepoSchema.safeParse(parseJsonSafe(apiRes.body));
  if (!repoParsed.success) return null;

  const repo = repoParsed.data;
  const branch = repo.default_branch ?? "main";
  const readmeRes = await safeFetch(
    `https://raw.githubusercontent.com/${target.owner}/${target.repo}/${branch}/README.md`,
  );
  const readmeLead = readmeRes.ok
    ? truncateText(readmeRes.body.trim(), GITHUB_README_MAX_CHARS)
    : "";

  const desc = nonEmpty(repo.description);
  const lang = nonEmpty(repo.language);
  const topics = repo.topics ?? [];
  const metaLines = [
    `Repository: ${repo.full_name}`,
    desc === null ? "" : `Description: ${desc}`,
    lang === null ? "" : `Language: ${lang}`,
    topics.length > 0 ? `Topics: ${topics.join(", ")}` : "",
  ].filter((line) => line.length > 0);

  return {
    source: "github",
    canonicalUrl: repo.html_url ?? `https://github.com/${repo.full_name}`,
    extractedTitle: repo.full_name,
    excerpt: [metaLines.join("\n"), readmeLead]
      .filter((part) => part.length > 0)
      .join("\n\n"),
    mirrors: [],
  };
}

function parseYouTubeCanonicalUrl(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
  if (host === "youtu.be") {
    const videoId = parsed.pathname.split("/").find((seg) => seg.length > 0);
    return videoId === undefined
      ? null
      : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  }
  if (host !== "youtube.com" && host !== "m.youtube.com") return null;
  if (parsed.pathname === "/watch") {
    const videoId = nonEmpty(parsed.searchParams.get("v"));
    return videoId === null
      ? null
      : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  }
  const shortMatch = /^\/(?:shorts|live)\/([^/]+)/u.exec(parsed.pathname);
  return shortMatch?.[1] === undefined
    ? null
    : `https://www.youtube.com/watch?v=${encodeURIComponent(shortMatch[1])}`;
}

async function resolveYouTube(
  parsed: URL,
  safeFetch: SafeFetchFn,
): Promise<DomainResolutionResult | null> {
  const canonicalUrl = parseYouTubeCanonicalUrl(parsed);
  if (canonicalUrl === null) return null;
  const res = await safeFetch(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
  );
  if (!res.ok) return null;
  const oembed = YouTubeOembedSchema.safeParse(parseJsonSafe(res.body));
  if (!oembed.success) return null;

  const author = nonEmpty(oembed.data.author_name);
  const excerpt = [
    `YouTube video: ${oembed.data.title}`,
    author === null ? "" : `Channel: ${author}`,
  ]
    .filter((line) => line.length > 0)
    .join("\n");

  return {
    source: "youtube",
    canonicalUrl,
    extractedTitle: oembed.data.title,
    excerpt,
    mirrors: [],
  };
}

async function resolveWikipedia(
  parsed: URL,
  safeFetch: SafeFetchFn,
): Promise<DomainResolutionResult | null> {
  const host = parsed.hostname.toLowerCase();
  const hostMatch = /^([a-z]{2,12}(?:-[a-z]+)?)(?:\.m)?\.wikipedia\.org$/u.exec(
    host,
  );
  const pathMatch = /^\/wiki\/([^#?]+)$/u.exec(parsed.pathname);
  if (hostMatch?.[1] === undefined || pathMatch?.[1] === undefined) return null;

  const res = await safeFetch(
    `https://${hostMatch[1]}.wikipedia.org/api/rest_v1/page/summary/${pathMatch[1]}`,
  );
  if (!res.ok) return null;
  const summary = WikipediaSummarySchema.safeParse(parseJsonSafe(res.body));
  if (!summary.success) return null;

  const excerpt = [
    summary.data.title,
    summary.data.description ?? "",
    summary.data.extract ?? "",
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");

  return {
    source: "wikipedia",
    canonicalUrl: summary.data.content_urls?.desktop?.page ?? parsed.href,
    extractedTitle: summary.data.title,
    excerpt,
    mirrors: [],
  };
}

function extractRedditComments(
  children: readonly { readonly data?: unknown }[],
): readonly string[] {
  const lines: string[] = [];
  for (const child of children.slice(0, 3)) {
    const parsed = RedditCommentDataSchema.safeParse(child.data);
    if (!parsed.success) continue;
    const body = nonEmpty(parsed.data.body);
    if (body !== null) {
      lines.push(
        `${parsed.data.author ?? "redditor"}: ${truncateText(body, 400)}`,
      );
    }
  }
  return lines;
}

function redditExcerpt(
  post: z.infer<typeof RedditPostDataSchema>,
  comments: readonly string[],
): string {
  const sub = nonEmpty(post.subreddit);
  const header = [sub === null ? "Reddit" : `r/${sub}`, nonEmpty(post.title)]
    .filter((part) => part !== null)
    .join(" — ");
  return [header, nonEmpty(post.selftext), ...comments]
    .filter((part) => part !== null && part.length > 0)
    .join("\n\n");
}

async function resolveReddit(
  parsed: URL,
  safeFetch: SafeFetchFn,
): Promise<DomainResolutionResult | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
  if (!REDDIT_HOSTS.has(host)) return null;
  if (!/^\/r\/[^/]+\/comments\/[^/]+/u.test(parsed.pathname)) return null;

  const cleanPath = parsed.pathname.replace(/\/+$/u, "");
  const res = await safeFetch(
    `https://old.reddit.com${cleanPath}.json?raw_json=1`,
  );
  if (!res.ok) return null;
  const listings = RedditListingSchema.safeParse(parseJsonSafe(res.body));
  if (!listings.success) return null;

  const post = RedditPostDataSchema.safeParse(
    listings.data[0]?.data?.children?.[0]?.data,
  );
  if (!post.success) return null;

  const excerpt = redditExcerpt(
    post.data,
    extractRedditComments(listings.data[1]?.data?.children ?? []),
  );
  if (excerpt.length === 0) return null;

  const permalink = nonEmpty(post.data.permalink);
  return {
    source: "reddit",
    canonicalUrl:
      permalink === null ? parsed.href : `https://www.reddit.com${permalink}`,
    extractedTitle: nonEmpty(post.data.title),
    excerpt,
    mirrors: [],
  };
}

export async function resolveDomainUrl(
  rawUrl: string,
  safeFetch: SafeFetchFn,
): Promise<DomainResolutionResult | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  return (
    (await resolveArxiv(rawUrl, safeFetch)) ??
    (await resolveGitHub(parsed, safeFetch)) ??
    (await resolveYouTube(parsed, safeFetch)) ??
    (await resolveWikipedia(parsed, safeFetch)) ??
    (await resolveReddit(parsed, safeFetch))
  );
}
