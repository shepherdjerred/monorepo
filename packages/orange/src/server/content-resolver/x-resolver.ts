import { Parser } from "htmlparser2";
import type { z } from "zod";
import {
  TweetPreviewSchema,
  type StoryMirrorLink,
  type TweetPreview,
} from "@shepherdjerred/orange/shared/categories.ts";
import type { SsrfSafeFetchFn as SafeFetchFn } from "@shepherdjerred/errors-config/ssrf";
import { truncateText } from "./truncate.ts";
import {
  FxTwitterResponseSchema,
  VxTwitterResponseSchema,
  XOembedResponseSchema,
  type FxTwitterArticleSchema,
  type FxTwitterTweetSchema,
} from "./x-schemas.ts";

const X_HOSTS = new Set([
  "x.com",
  "twitter.com",
  "mobile.twitter.com",
  "mobile.x.com",
]);

const X_STATUS_PATH_PATTERN = /^\/(\w{1,32})\/status(?:es)?\/(\d+)(?:\/|$)/u;

export type ParsedXStatusUrl = {
  readonly handle: string;
  readonly statusId: string;
};

export type XResolutionResult = {
  readonly source: "fxtwitter" | "vxtwitter" | "x_oembed" | null;
  readonly extractedTitle: string | null;
  readonly excerpt: string;
  readonly tweetPreview: TweetPreview | null;
  readonly mirrors: readonly StoryMirrorLink[];
};

export function parseXStatusUrl(rawUrl: string): ParsedXStatusUrl | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (!X_HOSTS.has(host)) return null;
    const match = X_STATUS_PATH_PATTERN.exec(parsed.pathname);
    if (match?.[1] === undefined || match[2] === undefined) return null;
    return { handle: match[1], statusId: match[2] };
  } catch {
    return null;
  }
}

export function buildXMirrors(
  parsed: ParsedXStatusUrl,
): readonly StoryMirrorLink[] {
  return [
    {
      kind: "fxtwitter",
      label: "fxtwitter",
      url: `https://fxtwitter.com/${parsed.handle}/status/${parsed.statusId}`,
      sourceCommentId: null,
    },
    {
      kind: "vxtwitter",
      label: "vxtwitter",
      url: `https://vxtwitter.com/${parsed.handle}/status/${parsed.statusId}`,
      sourceCommentId: null,
    },
  ];
}

function clampCount(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(0, Math.trunc(value));
}

function normalizeWhitespace(value: string): string {
  return value.replaceAll(/\s+/gu, " ").trim();
}

function parseJsonSafe(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

function extractArticleBody(
  article: z.infer<typeof FxTwitterArticleSchema> | null | undefined,
): string {
  if (article === null || article === undefined) return "";
  const parts: string[] = [];
  const title = article.title?.trim() ?? "";
  if (title.length > 0) parts.push(title);
  const blockTexts = (article.content?.blocks ?? [])
    .map((block) => block.text?.trim() ?? "")
    .filter((line) => line.length > 0);
  if (blockTexts.length > 0) {
    parts.push(blockTexts.join("\n"));
  } else {
    const preview = article.preview_text?.trim() ?? "";
    if (preview.length > 0) parts.push(preview);
  }
  return parts.join("\n\n");
}

function buildExcerpt(input: {
  readonly authorName: string;
  readonly authorHandle: string;
  readonly body: string;
  readonly mediaAlt: string | null;
  readonly quoteAuthor?: string | undefined;
  readonly quoteText?: string | undefined;
}): string {
  const sections = [
    `${input.authorName} (@${input.authorHandle}): ${input.body}`,
  ];
  if (input.mediaAlt !== null && input.mediaAlt.length > 0) {
    sections.push(`Media description: ${input.mediaAlt}`);
  }
  if (input.quoteText !== undefined && input.quoteText.trim().length > 0) {
    sections.push(
      `Quoted @${input.quoteAuthor ?? "quoted"}: ${input.quoteText.trim()}`,
    );
  }
  return sections.join("\n\n");
}

function extractMediaAlt(
  items: readonly { readonly altText?: string | null | undefined }[],
): string | null {
  const alts = items
    .map((item) => item.altText?.trim() ?? "")
    .filter((alt) => alt.length > 0);
  return alts.length === 0
    ? null
    : truncateText([...new Set(alts)].join(" | "), 400);
}

function collectFxMedia(
  media: z.infer<typeof FxTwitterTweetSchema>["media"],
): readonly { readonly altText?: string | null | undefined }[] {
  return [
    ...(media?.all ?? []),
    ...(media?.photos ?? []),
    ...(media?.videos ?? []),
  ];
}

function isSelfReply(
  replyingTo: string | null | undefined,
  authorHandle: string,
): boolean {
  return (
    replyingTo !== null &&
    replyingTo !== undefined &&
    replyingTo.toLowerCase() === authorHandle.toLowerCase()
  );
}

function buildFxResult(
  tweet: z.infer<typeof FxTwitterTweetSchema>,
  fallbackHandle: string,
  mirrors: readonly StoryMirrorLink[],
): XResolutionResult | null {
  const rawText = [tweet.text?.trim() ?? "", extractArticleBody(tweet.article)]
    .filter((part) => part.length > 0)
    .join("\n\n");
  if (rawText.length === 0) return null;

  const authorHandle = (tweet.author?.screen_name ?? fallbackHandle).slice(
    0,
    64,
  );
  const authorName = truncateText(tweet.author?.name ?? authorHandle, 120);
  const mediaItems = collectFxMedia(tweet.media);
  const mediaAlt = extractMediaAlt(mediaItems);
  const tweetPreview = TweetPreviewSchema.parse({
    authorName,
    authorHandle,
    text: truncateText(rawText, 2000),
    createdAt: tweet.created_at ?? null,
    likes: clampCount(tweet.likes),
    reposts: clampCount(tweet.retweets),
    replies: clampCount(tweet.replies),
    hasMedia: mediaItems.length > 0,
    mediaAlt,
    isThread: isSelfReply(tweet.replying_to, authorHandle),
    source: "fxtwitter",
  });

  return {
    source: "fxtwitter",
    extractedTitle: `${authorName} (@${authorHandle}) on X`,
    excerpt: buildExcerpt({
      authorName,
      authorHandle,
      body: rawText,
      mediaAlt,
      quoteAuthor: tweet.quote?.author?.screen_name,
      quoteText: tweet.quote?.text,
    }),
    tweetPreview,
    mirrors,
  };
}

async function tryFxTwitter(
  parsed: ParsedXStatusUrl,
  safeFetch: SafeFetchFn,
  mirrors: readonly StoryMirrorLink[],
): Promise<XResolutionResult | null> {
  const res = await safeFetch(
    `https://api.fxtwitter.com/${parsed.handle}/status/${parsed.statusId}`,
  );
  if (!res.ok) return null;
  const parsedBody = FxTwitterResponseSchema.safeParse(parseJsonSafe(res.body));
  if (!parsedBody.success || parsedBody.data.tweet === undefined) return null;
  return buildFxResult(parsedBody.data.tweet, parsed.handle, mirrors);
}

async function tryVxTwitter(
  parsed: ParsedXStatusUrl,
  safeFetch: SafeFetchFn,
  mirrors: readonly StoryMirrorLink[],
): Promise<XResolutionResult | null> {
  const res = await safeFetch(
    `https://api.vxtwitter.com/${parsed.handle}/status/${parsed.statusId}`,
  );
  if (!res.ok) return null;
  const parsedBody = VxTwitterResponseSchema.safeParse(parseJsonSafe(res.body));
  if (!parsedBody.success) return null;

  const data = parsedBody.data;
  const text = data.text?.trim() ?? "";
  if (text.length === 0) return null;

  const authorHandle = (data.user_screen_name ?? parsed.handle).slice(0, 64);
  const authorName = truncateText(data.user_name ?? authorHandle, 120);
  const mediaItems = data.media_extended ?? [];
  const mediaAlt = extractMediaAlt(mediaItems);
  const tweetPreview = TweetPreviewSchema.parse({
    authorName,
    authorHandle,
    text: truncateText(text, 2000),
    createdAt: data.date ?? null,
    likes: clampCount(data.likes),
    reposts: clampCount(data.retweets),
    replies: clampCount(data.replies),
    hasMedia: data.hasMedia === true || mediaItems.length > 0,
    mediaAlt,
    isThread: false,
    source: "vxtwitter",
  });

  return {
    source: "vxtwitter",
    extractedTitle: `${authorName} (@${authorHandle}) on X`,
    excerpt: buildExcerpt({
      authorName,
      authorHandle,
      body: text,
      mediaAlt,
      quoteAuthor: data.qrt?.user_screen_name,
      quoteText: data.qrt?.text,
    }),
    tweetPreview,
    mirrors,
  };
}

function extractOembedText(html: string): string {
  const pChunks: string[] = [];
  const fallbackChunks: string[] = [];
  let inParagraph = false;
  let skipDepth = 0;
  const parser = new Parser(
    {
      onopentag(rawName) {
        const name = rawName.toLowerCase();
        if (name === "script" || name === "style") {
          skipDepth += 1;
          return;
        }
        if (skipDepth > 0) return;
        if (name === "p") inParagraph = true;
        if (name === "br" && inParagraph) pChunks.push("\n");
      },
      ontext(data) {
        if (skipDepth > 0) return;
        fallbackChunks.push(data);
        if (inParagraph) pChunks.push(data);
      },
      onclosetag(rawName) {
        const name = rawName.toLowerCase();
        if (name === "script" || name === "style") {
          if (skipDepth > 0) skipDepth -= 1;
          return;
        }
        if (name === "p") inParagraph = false;
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  const preferred = normalizeWhitespace(pChunks.join(""));
  return preferred.length > 0
    ? preferred
    : normalizeWhitespace(fallbackChunks.join(""));
}

async function tryXOembed(
  parsed: ParsedXStatusUrl,
  safeFetch: SafeFetchFn,
  mirrors: readonly StoryMirrorLink[],
): Promise<XResolutionResult | null> {
  const statusUrl = `https://x.com/${parsed.handle}/status/${parsed.statusId}`;
  const res = await safeFetch(
    `https://publish.twitter.com/oembed?url=${encodeURIComponent(statusUrl)}&omit_script=true`,
  );
  if (!res.ok) return null;
  const parsedBody = XOembedResponseSchema.safeParse(parseJsonSafe(res.body));
  if (!parsedBody.success) return null;

  const text = extractOembedText(parsedBody.data.html);
  if (text.length === 0) return null;

  const authorHandle = parsed.handle.slice(0, 64);
  const authorName = truncateText(
    parsedBody.data.author_name ?? authorHandle,
    120,
  );
  const tweetPreview = TweetPreviewSchema.parse({
    authorName,
    authorHandle,
    text: truncateText(text, 2000),
    createdAt: null,
    likes: null,
    reposts: null,
    replies: null,
    hasMedia: false,
    mediaAlt: null,
    isThread: false,
    source: "oembed",
  });

  return {
    source: "x_oembed",
    extractedTitle: `${authorName} (@${authorHandle}) on X`,
    excerpt: buildExcerpt({
      authorName,
      authorHandle,
      body: text,
      mediaAlt: null,
    }),
    tweetPreview,
    mirrors,
  };
}

export async function resolveXStatus(
  rawUrl: string,
  safeFetch: SafeFetchFn,
): Promise<XResolutionResult | null> {
  const parsed = parseXStatusUrl(rawUrl);
  if (parsed === null) return null;
  const mirrors = buildXMirrors(parsed);

  const fx = await tryFxTwitter(parsed, safeFetch, mirrors);
  if (fx !== null) return fx;
  const vx = await tryVxTwitter(parsed, safeFetch, mirrors);
  if (vx !== null) return vx;
  const oembed = await tryXOembed(parsed, safeFetch, mirrors);
  if (oembed !== null) return oembed;

  return {
    source: null,
    extractedTitle: null,
    excerpt: "",
    tweetPreview: null,
    mirrors,
  };
}
