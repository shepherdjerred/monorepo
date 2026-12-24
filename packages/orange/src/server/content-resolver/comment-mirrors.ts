import type { StoryMirrorLink } from "@shepherdjerred/orange/shared/categories.ts";
import type {
  RichTextBlock,
  RichTextInline,
} from "@shepherdjerred/orange/shared/types.ts";
import type { UpstreamComment } from "@shepherdjerred/orange/server/hn-upstream/types.ts";

/** Country registries that sell names one level down, such as co.uk. */
const MULTI_PART_TLD_PATTERN = /^(?:ac|co|com|edu|gov|net|org)\.[a-z]{2}$/u;

const ARCHIVE_HOSTS = new Set([
  "archive.is",
  "archive.ph",
  "archive.today",
  "archive.md",
  "archive.li",
  "archive.vn",
  "freedium.cfd",
  "scribe.rip",
  "smry.ai",
]);

const GIFT_QUERY_PARAMS: readonly string[] = [
  "unlocked_article_code",
  "st",
  "gift_code",
  "share_token",
  "gift",
];

const PUBLISHER_GIFT_HOST_TO_DOMAIN: Readonly<Record<string, string>> = {
  "gift.ft.com": "ft.com",
  "wapo.st": "washingtonpost.com",
  "nyti.ms": "nytimes.com",
};

const TEXT_URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gu;

export type HarvestCommentMirrorsInput = {
  readonly storyUrl: string | null;
  readonly storyDomain: string | null;
  readonly comments: readonly UpstreamComment[];
};

export function registrableDomain(rawHost: string): string {
  const clean = rawHost
    .trim()
    .toLowerCase()
    .replace(/\.+$/u, "")
    .replace(/^www\./u, "");
  const parts = clean.split(".").filter((part) => part.length > 0);
  if (parts.length <= 2) return parts.join(".");
  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_TLD_PATTERN.test(lastTwo)) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

function parseHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function stripTrailingPunctuation(raw: string): string {
  let result = raw.replace(/[.,;:!?'"\]]+$/u, "");
  while (result.endsWith(")")) {
    const opens = (result.match(/\(/gu) ?? []).length;
    const closes = (result.match(/\)/gu) ?? []).length;
    if (closes > opens) {
      result = result.slice(0, -1);
    } else {
      break;
    }
  }
  return result;
}

function extractUrlsFromText(text: string, out: string[]): void {
  for (const match of text.matchAll(TEXT_URL_PATTERN)) {
    const cleaned = stripTrailingPunctuation(match[0]);
    if (cleaned.length > 0) out.push(cleaned);
  }
}

function extractUrlsFromInlines(
  inlines: readonly RichTextInline[],
  out: string[],
): void {
  for (const node of inlines) {
    switch (node.type) {
      case "link": {
        out.push(node.href);
        break;
      }
      case "text":
      case "code": {
        extractUrlsFromText(node.value, out);
        break;
      }
      case "italic":
      case "bold": {
        extractUrlsFromInlines(node.children, out);
        break;
      }
      case "br": {
        break;
      }
    }
  }
}

function extractUrlsFromBlocks(blocks: readonly RichTextBlock[]): string[] {
  const urls: string[] = [];
  for (const block of blocks) {
    if (block.type === "paragraph") {
      extractUrlsFromInlines(block.children, urls);
    } else {
      extractUrlsFromText(block.value, urls);
    }
  }
  return urls;
}

function resolveStoryRegistrableDomain(
  storyUrl: string | null,
  storyDomain: string | null,
): string | null {
  if (storyUrl !== null) {
    const parsed = parseHttpUrl(storyUrl);
    if (parsed !== null) return registrableDomain(parsed.hostname);
  }
  if (storyDomain !== null && storyDomain.trim().length > 0) {
    const hostPart = storyDomain.trim().split("/")[0] ?? "";
    if (hostPart.length > 0) return registrableDomain(hostPart);
  }
  return null;
}

function matchesArchiveHost(host: string): boolean {
  if (ARCHIVE_HOSTS.has(host)) return true;
  for (const archiveHost of ARCHIVE_HOSTS) {
    if (host.endsWith(`.${archiveHost}`)) return true;
  }
  return false;
}

function isGiftLinkForStory(
  parsed: URL,
  normalizedHost: string,
  storyRegDomain: string | null,
): boolean {
  if (storyRegDomain === null) return false;

  const mappedGiftDomain = PUBLISHER_GIFT_HOST_TO_DOMAIN[normalizedHost];
  if (mappedGiftDomain !== undefined) {
    return (
      mappedGiftDomain === storyRegDomain ||
      registrableDomain(normalizedHost) === storyRegDomain
    );
  }

  if (registrableDomain(normalizedHost) !== storyRegDomain) {
    return false;
  }

  for (const param of GIFT_QUERY_PARAMS) {
    if (parsed.searchParams.has(param)) return true;
  }

  const lowerPath = parsed.pathname.toLowerCase();
  return lowerPath.includes("/gift/") || lowerPath.includes("/share/");
}

/** True when an archive link names, in its own path, a page on another site. */
function archivesAnotherSite(
  parsed: URL,
  storyRegDomain: string | null,
): boolean {
  const target = /https?(?::|%3a)(?:\/|%2f)+([^/:?#%]+)/iu.exec(
    `${parsed.pathname}${parsed.search}`,
  )?.[1];
  return (
    target !== undefined &&
    storyRegDomain !== null &&
    registrableDomain(target) !== storyRegDomain
  );
}

function classifyCommentUrl(
  rawUrl: string,
  commentId: number,
  storyRegDomain: string | null,
  storyHref: string | null,
): StoryMirrorLink | null {
  const parsed = parseHttpUrl(rawUrl);
  if (parsed === null) return null;
  if (storyHref !== null && parsed.href === storyHref) return null;

  const normalizedHost = parsed.hostname.toLowerCase().replace(/^www\./u, "");
  const hasPathOrQuery =
    (parsed.pathname.length > 1 || parsed.search.length > 0) &&
    !archivesAnotherSite(parsed, storyRegDomain);

  if (hasPathOrQuery && normalizedHost === "web.archive.org") {
    return {
      kind: "wayback",
      label: "wayback",
      url: parsed.href,
      sourceCommentId: commentId,
    };
  }

  if (hasPathOrQuery && matchesArchiveHost(normalizedHost)) {
    return {
      kind: "archive",
      label: "archive",
      url: parsed.href,
      sourceCommentId: commentId,
    };
  }

  if (isGiftLinkForStory(parsed, normalizedHost, storyRegDomain)) {
    return {
      kind: "gift",
      label: "gift link",
      url: parsed.href,
      sourceCommentId: commentId,
    };
  }

  return null;
}

function collectCommentUrls(
  comment: UpstreamComment,
  storyRegDomain: string | null,
  storyHref: string | null,
  state: { readonly seenUrls: Set<string>; readonly out: StoryMirrorLink[] },
): void {
  if (comment.deleted || comment.dead) return;
  for (const candidateUrl of extractUrlsFromBlocks(comment.blocks)) {
    const mirror = classifyCommentUrl(
      candidateUrl,
      comment.id,
      storyRegDomain,
      storyHref,
    );
    if (mirror !== null && !state.seenUrls.has(mirror.url)) {
      state.seenUrls.add(mirror.url);
      state.out.push(mirror);
    }
  }
}

function walkComments(
  comments: readonly UpstreamComment[],
  storyRegDomain: string | null,
  storyHref: string | null,
  state: { readonly seenUrls: Set<string>; readonly out: StoryMirrorLink[] },
): void {
  for (const comment of comments) {
    collectCommentUrls(comment, storyRegDomain, storyHref, state);
    if (comment.children.length > 0) {
      walkComments(comment.children, storyRegDomain, storyHref, state);
    }
  }
}

export function countComments(comments: readonly UpstreamComment[]): number {
  let total = 0;
  for (const comment of comments) {
    total += 1;
    if (comment.children.length > 0) {
      total += countComments(comment.children);
    }
  }
  return total;
}

export function harvestCommentMirrors(
  input: HarvestCommentMirrorsInput,
): readonly StoryMirrorLink[] {
  const storyRegDomain = resolveStoryRegistrableDomain(
    input.storyUrl,
    input.storyDomain,
  );
  const storyHref =
    input.storyUrl === null
      ? null
      : (parseHttpUrl(input.storyUrl)?.href ?? null);
  const out: StoryMirrorLink[] = [];
  walkComments(input.comments, storyRegDomain, storyHref, {
    seenUrls: new Set<string>(),
    out,
  });
  return out;
}
