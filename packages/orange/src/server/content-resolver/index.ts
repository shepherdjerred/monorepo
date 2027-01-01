import type {
  StoryMirrorLink,
  TweetPreview,
} from "@shepherdjerred/orange/shared/categories.ts";
import type {
  RichTextBlock,
  RichTextInline,
} from "@shepherdjerred/orange/shared/types.ts";
import type {
  UpstreamComment,
  UpstreamStory,
} from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import {
  extractArticleFromHtml,
  hasExplicitPaywallSignal,
  looksPaywalled,
  type ExtractedArticle,
} from "./article-extractor.ts";
import { countComments, harvestCommentMirrors } from "./comment-mirrors.ts";
import {
  buildArxivAbsMirror,
  parseArxivPaperId,
  resolveDomainUrl,
} from "./domain-resolvers.ts";
import { buildFixtureOutcome } from "./fixture-presets.ts";
import type {
  DnsLookupFn,
  SsrfFetchResult,
  SsrfSafeFetchFn as SafeFetchFn,
} from "@shepherdjerred/errors-config/ssrf";
import { ssrfSafeFetch } from "./ssrf-fetch.ts";
import { truncateText } from "./truncate.ts";
import { resolveWaybackSnapshot } from "./wayback.ts";
import type { ContentResolutionSource } from "@shepherdjerred/orange/server/store-category-types.ts";
import type { ContentResolver } from "./types.ts";
import {
  buildXMirrors,
  parseXStatusUrl,
  resolveXStatus,
} from "./x-resolver.ts";

const MAX_EXCERPT_CHARS = 6000;
const MIN_USABLE_ARTICLE_CHARS = 80;
const MIN_UNLOCKED_ARTICLE_CHARS = 120;
const MAX_HN_COMMENT_SNIPPET_CHARS = 360;
const TOP_HN_COMMENTS_LIMIT = 3;

export type LiveContentResolverOptions = {
  readonly safeFetch?: SafeFetchFn | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly lookup?: DnsLookupFn | undefined;
};

type ResolutionOutcome = {
  readonly contentSource: ContentResolutionSource;
  readonly canonicalUrl: string | null;
  readonly extractedTitle: string | null;
  readonly bodyExcerpt: string;
  readonly extraMirrors: readonly StoryMirrorLink[];
  readonly tweetPreview: TweetPreview | null;
};

function inlineToText(inline: RichTextInline): string {
  if (inline.type === "text" || inline.type === "code") return inline.value;
  if (inline.type === "link") return inline.label;
  if (inline.type === "br") return "\n";
  return inline.children.map((child) => inlineToText(child)).join("");
}

function blocksToPlainText(blocks: readonly RichTextBlock[]): string {
  return blocks
    .map((block) =>
      block.type === "pre"
        ? block.value
        : block.children.map((inline) => inlineToText(inline)).join(""),
    )
    .map((line) => line.replaceAll(/\s+/gu, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function collectTopCommentSnippets(
  comments: readonly UpstreamComment[],
): readonly string[] {
  const snippets: string[] = [];
  for (const comment of comments) {
    if (snippets.length >= TOP_HN_COMMENTS_LIMIT) break;
    if (comment.deleted || comment.dead) continue;
    const text = blocksToPlainText(comment.blocks);
    if (text.length === 0) continue;
    snippets.push(
      `- ${comment.by ?? "hn-user"}: ${truncateText(text, MAX_HN_COMMENT_SNIPPET_CHARS)}`,
    );
  }
  return snippets;
}

function buildHnGroundingHeader(
  story: UpstreamStory,
  comments: readonly UpstreamComment[],
): string {
  const sections: string[] = [`Title: ${story.title}`];
  if (story.domain !== null && story.domain.length > 0) {
    sections.push(`Domain: ${story.domain}`);
  }
  const storyText = blocksToPlainText(story.textBlocks);
  if (storyText.length > 0) {
    sections.push(`HN Submission Text:\n${storyText}`);
  }
  const topComments = collectTopCommentSnippets(comments);
  if (topComments.length > 0) {
    sections.push(`Top HN Comments:\n${topComments.join("\n")}`);
  }
  return sections.join("\n");
}

function mergeMirrors(
  ...groups: readonly (readonly StoryMirrorLink[])[]
): readonly StoryMirrorLink[] {
  const seen = new Set<string>();
  const merged: StoryMirrorLink[] = [];
  for (const group of groups) {
    for (const mirror of group) {
      if (!seen.has(mirror.url)) {
        seen.add(mirror.url);
        merged.push(mirror);
      }
    }
  }
  return merged;
}

function finalizeExcerpt(header: string, bodyExcerpt: string): string {
  const trimmed = bodyExcerpt.trim();
  const combined =
    trimmed.length > 0 ? `${header}\n\nArticle Content:\n${trimmed}` : header;
  return truncateText(combined, MAX_EXCERPT_CHARS);
}

function computeContentHash(excerpt: string): string {
  return new Bun.CryptoHasher("sha256").update(excerpt).digest("hex");
}

function deterministicMirrorsForUrl(
  rawUrl: string | null,
): readonly StoryMirrorLink[] {
  if (rawUrl === null) return [];
  const xParsed = parseXStatusUrl(rawUrl);
  if (xParsed !== null) return buildXMirrors(xParsed);
  const arxiv = parseArxivPaperId(rawUrl);
  if (arxiv?.isPdf === true) return [buildArxivAbsMirror(arxiv.paperId)];
  return [];
}

function extractHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return "";
  }
}

async function tryGiftFallback(
  commentMirrors: readonly StoryMirrorLink[],
  safeFetch: SafeFetchFn,
  storyUrl: string,
): Promise<ResolutionOutcome | null> {
  const giftMirror = commentMirrors.find((mirror) => mirror.kind === "gift");
  if (giftMirror === undefined) return null;
  const res = await safeFetch(giftMirror.url);
  if (!res.ok || res.body.length === 0) return null;
  const extracted = extractArticleFromHtml(res.body, res.finalUrl);
  if (
    hasExplicitPaywallSignal(res.status, res.body, extracted.text) ||
    extracted.text.length < MIN_UNLOCKED_ARTICLE_CHARS
  ) {
    return null;
  }
  return {
    contentSource: "gift_link",
    canonicalUrl: extracted.canonicalUrl ?? storyUrl,
    extractedTitle: extracted.title,
    bodyExcerpt: extracted.text,
    extraMirrors: [],
    tweetPreview: null,
  };
}

async function tryWaybackFallback(
  storyUrl: string,
  extracted: ExtractedArticle | null,
  safeFetch: SafeFetchFn,
): Promise<ResolutionOutcome | null> {
  const wayback = await resolveWaybackSnapshot(storyUrl, safeFetch, true);
  if (wayback === null) return null;
  const usable = wayback.excerpt.length >= MIN_UNLOCKED_ARTICLE_CHARS;
  return {
    contentSource: usable ? "wayback" : "hn_only",
    canonicalUrl: extracted?.canonicalUrl ?? storyUrl,
    extractedTitle: wayback.extractedTitle ?? extracted?.title ?? null,
    bodyExcerpt: usable ? wayback.excerpt : "",
    extraMirrors: [wayback.mirror],
    tweetPreview: null,
  };
}

function readDirectArticle(
  res: SsrfFetchResult,
  extracted: ReturnType<typeof extractArticleFromHtml>,
  storyUrl: string,
): ResolutionOutcome | null {
  const host = extractHost(res.finalUrl || storyUrl);
  if (
    !res.ok ||
    extracted.text.length < MIN_USABLE_ARTICLE_CHARS ||
    looksPaywalled(res.status, host, res.body, extracted.text)
  ) {
    return null;
  }
  return {
    contentSource: "direct",
    canonicalUrl: extracted.canonicalUrl ?? res.finalUrl,
    extractedTitle: extracted.title,
    bodyExcerpt: extracted.text,
    extraMirrors: [],
    tweetPreview: null,
  };
}

async function resolveDirectAndFallbacks(
  storyUrl: string,
  commentMirrors: readonly StoryMirrorLink[],
  safeFetch: SafeFetchFn,
): Promise<ResolutionOutcome> {
  const res = await safeFetch(storyUrl);
  const extracted =
    res.body.length > 0 ? extractArticleFromHtml(res.body, res.finalUrl) : null;
  const direct =
    extracted === null ? null : readDirectArticle(res, extracted, storyUrl);
  return (
    direct ??
    (await tryGiftFallback(commentMirrors, safeFetch, storyUrl)) ??
    (await tryWaybackFallback(storyUrl, extracted, safeFetch)) ?? {
      contentSource: "hn_only",
      canonicalUrl: extracted?.canonicalUrl ?? null,
      extractedTitle: extracted?.title ?? null,
      bodyExcerpt: "",
      extraMirrors: [],
      tweetPreview: null,
    }
  );
}

async function resolveRemoteStory(
  storyUrl: string,
  commentMirrors: readonly StoryMirrorLink[],
  safeFetch: SafeFetchFn,
): Promise<ResolutionOutcome> {
  const xResult = await resolveXStatus(storyUrl, safeFetch);
  if (xResult !== null) {
    return {
      contentSource: xResult.source ?? "hn_only",
      canonicalUrl: storyUrl,
      extractedTitle: xResult.extractedTitle,
      bodyExcerpt: xResult.excerpt,
      extraMirrors: xResult.mirrors,
      tweetPreview: xResult.tweetPreview,
    };
  }

  const domainResult = await resolveDomainUrl(storyUrl, safeFetch);
  if (domainResult !== null && domainResult.excerpt.length > 0) {
    return {
      contentSource: domainResult.source,
      canonicalUrl: domainResult.canonicalUrl,
      extractedTitle: domainResult.extractedTitle,
      bodyExcerpt: domainResult.excerpt,
      extraMirrors: domainResult.mirrors,
      tweetPreview: null,
    };
  }

  return resolveDirectAndFallbacks(storyUrl, commentMirrors, safeFetch);
}

export function createLiveContentResolver(
  options: LiveContentResolverOptions = {},
): ContentResolver {
  const safeFetch: SafeFetchFn =
    options.safeFetch ??
    ((targetUrl, reqOptions) =>
      ssrfSafeFetch(targetUrl, {
        ...reqOptions,
        lookup: reqOptions?.lookup ?? options.lookup,
        fetchImpl: reqOptions?.fetchImpl ?? options.fetchImpl,
      }));

  return {
    harvestCommentMirrors,
    async resolveStory({ story, comments = [], allowArticleFetch }) {
      const commentMirrors = harvestCommentMirrors({
        storyUrl: story.url,
        storyDomain: story.domain,
        comments,
      });
      const commentScanCount = countComments(comments);
      const header = buildHnGroundingHeader(story, comments);
      const staticMirrors = deterministicMirrorsForUrl(story.url);

      if (allowArticleFetch === false || story.url === null) {
        const excerpt = finalizeExcerpt(header, "");
        return {
          hnItemId: story.id,
          url: story.url,
          canonicalUrl: story.url,
          domain: story.domain,
          contentSource: "hn_only",
          extractedTitle: null,
          excerpt,
          contentHash: computeContentHash(excerpt),
          mirrors: mergeMirrors(commentMirrors, staticMirrors),
          tweetPreview: null,
          commentScanCount,
        };
      }

      const outcome = await resolveRemoteStory(
        story.url,
        commentMirrors,
        safeFetch,
      );
      const excerpt = finalizeExcerpt(header, outcome.bodyExcerpt);
      return {
        hnItemId: story.id,
        url: story.url,
        canonicalUrl: outcome.canonicalUrl,
        domain: story.domain,
        contentSource: outcome.contentSource,
        extractedTitle: outcome.extractedTitle,
        excerpt,
        contentHash: computeContentHash(excerpt),
        mirrors: mergeMirrors(
          commentMirrors,
          staticMirrors,
          outcome.extraMirrors,
        ),
        tweetPreview: outcome.tweetPreview,
        commentScanCount,
      };
    },
  };
}

export function createFixtureContentResolver(): ContentResolver {
  return {
    harvestCommentMirrors,
    resolveStory({ story, comments = [] }) {
      const commentMirrors = harvestCommentMirrors({
        storyUrl: story.url,
        storyDomain: story.domain,
        comments,
      });
      const commentScanCount = countComments(comments);
      const header = buildHnGroundingHeader(story, comments);
      const fixture = buildFixtureOutcome(story);
      const excerpt = finalizeExcerpt(header, fixture.body);

      return Promise.resolve({
        hnItemId: story.id,
        url: story.url,
        canonicalUrl: story.url,
        domain: story.domain,
        contentSource: "fixture",
        extractedTitle: story.title,
        excerpt,
        contentHash: computeContentHash(excerpt),
        mirrors: mergeMirrors(commentMirrors, fixture.mirrors),
        tweetPreview: fixture.tweetPreview,
        commentScanCount,
      });
    },
  };
}
