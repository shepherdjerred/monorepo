import { Parser } from "htmlparser2";
import { z } from "zod";

const SKIPPED_TAGS = new Set([
  "script",
  "style",
  "nav",
  "header",
  "footer",
  "aside",
  "noscript",
  "template",
  "svg",
  "iframe",
]);

const BLOCK_BOUNDARY_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "blockquote",
  "pre",
  "div",
  "section",
  "article",
  "main",
  "br",
  "tr",
  "figcaption",
]);

const KNOWN_PAYWALL_DOMAINS: readonly string[] = [
  "nytimes.com",
  "wsj.com",
  "ft.com",
  "bloomberg.com",
  "economist.com",
  "washingtonpost.com",
  "theatlantic.com",
  "newyorker.com",
  "wired.com",
  "businessinsider.com",
  "theinformation.com",
  "barrons.com",
  "medium.com",
];

const PAYWALL_PHRASES: readonly string[] = [
  "subscribe to continue",
  "sign in to read",
  "subscribers only",
];

const ACCESSIBLE_FOR_FREE_FALSE_PATTERN =
  /["']?isAccessibleForFree["']?\s*:\s*(?:false|["']false["'])/iu;

const PAYWALL_DOMAIN_MIN_FREE_CHARS = 1500;

const JsonLdItemSchema = z.object({
  headline: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  articleBody: z.string().optional(),
  isAccessibleForFree: z.union([z.boolean(), z.string()]).optional(),
});

const JsonLdEnvelopeSchema = z.union([
  JsonLdItemSchema.extend({ "@graph": z.array(z.unknown()).optional() }),
  z.array(z.unknown()),
]);

export type ExtractedArticle = {
  readonly title: string | null;
  readonly description: string | null;
  readonly canonicalUrl: string | null;
  readonly jsonLdHeadline: string | null;
  readonly jsonLdDescription: string | null;
  readonly jsonLdArticleBody: string | null;
  readonly jsonLdAccessibleForFree: boolean | null;
  readonly text: string;
};

type MetaAccumulator = {
  ogTitle: string | null;
  description: string | null;
  ogDescription: string | null;
  canonicalUrl: string | null;
};

type JsonLdAccumulator = {
  headline: string | null;
  description: string | null;
  articleBody: string | null;
  accessibleForFree: boolean | null;
};

type ParseState = {
  readonly meta: MetaAccumulator;
  readonly jsonLd: JsonLdAccumulator;
  readonly blocks: string[];
  titleText: string;
  currentBlock: string;
  jsonLdBuffer: string;
  inTitle: boolean;
  inHead: boolean;
  inJsonLd: boolean;
  skipDepth: number;
};

function collapseWhitespace(value: string): string {
  return value.replaceAll(/\s+/gu, " ").trim();
}

function sanitizeHttpUrl(
  rawHref: string | undefined,
  baseUrl?: string,
): string | null {
  if (rawHref === undefined || rawHref.trim().length === 0) return null;
  try {
    const parsed =
      baseUrl === undefined
        ? new URL(rawHref.trim())
        : new URL(rawHref.trim(), baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function parseAccessibleForFree(
  value: boolean | string | undefined,
): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "false") return false;
    if (lower === "true") return true;
  }
  return null;
}

function textOrNull(raw: string | null | undefined): string | null {
  const text = collapseWhitespace(raw ?? "");
  return text.length > 0 ? text : null;
}

function applyJsonLdItem(raw: unknown, acc: JsonLdAccumulator): void {
  const parsed = JsonLdItemSchema.safeParse(raw);
  if (!parsed.success) return;
  const item = parsed.data;
  acc.headline ??= textOrNull(item.headline ?? item.name);
  acc.description ??= textOrNull(item.description);
  const body = textOrNull(item.articleBody);
  if (body !== null && body.length > (acc.articleBody?.length ?? 0)) {
    acc.articleBody = body;
  }
  const accessible = parseAccessibleForFree(item.isAccessibleForFree);
  if (accessible === false) {
    acc.accessibleForFree = false;
  } else if (accessible === true && acc.accessibleForFree === null) {
    acc.accessibleForFree = true;
  }
}

function collectJsonLd(rawJson: string, acc: JsonLdAccumulator): void {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawJson);
  } catch {
    return;
  }
  const envelope = JsonLdEnvelopeSchema.safeParse(decoded);
  if (!envelope.success) return;
  if (Array.isArray(envelope.data)) {
    for (const entry of envelope.data) applyJsonLdItem(entry, acc);
    return;
  }
  applyJsonLdItem(envelope.data, acc);
  for (const node of envelope.data["@graph"] ?? []) {
    applyJsonLdItem(node, acc);
  }
}

function handleMetaTag(
  attrs: Record<string, string>,
  meta: MetaAccumulator,
): void {
  const name = (attrs["name"] ?? "").trim().toLowerCase();
  const prop = (attrs["property"] ?? "").trim().toLowerCase();
  const content = collapseWhitespace(attrs["content"] ?? "");
  if (content.length === 0) return;
  if (name === "description" && meta.description === null) {
    meta.description = content;
  }
  if (prop === "og:description" && meta.ogDescription === null) {
    meta.ogDescription = content;
  }
  if (prop === "og:title" && meta.ogTitle === null) meta.ogTitle = content;
}

function handleLinkTag(
  attrs: Record<string, string>,
  meta: MetaAccumulator,
  baseUrl: string | undefined,
): void {
  if (meta.canonicalUrl !== null) return;
  const relTokens = (attrs["rel"] ?? "").toLowerCase().split(/\s+/u);
  if (relTokens.includes("canonical")) {
    meta.canonicalUrl = sanitizeHttpUrl(attrs["href"], baseUrl);
  }
}

function flushCurrentBlock(state: ParseState): void {
  const cleaned = collapseWhitespace(state.currentBlock);
  if (cleaned.length > 0) state.blocks.push(cleaned);
  state.currentBlock = "";
}

function handleOpenTag(
  name: string,
  attrs: Record<string, string>,
  state: ParseState,
  baseUrl: string | undefined,
): void {
  if (name === "head") state.inHead = true;
  if (name === "body") state.inHead = false;
  if (name === "title" && state.skipDepth === 0) {
    state.inTitle = true;
    return;
  }
  if (name === "script" && state.skipDepth === 0) {
    const typeAttr = (attrs["type"] ?? "").toLowerCase();
    if (typeAttr.includes("application/ld+json")) {
      state.inJsonLd = true;
      state.jsonLdBuffer = "";
    }
    state.skipDepth += 1;
    return;
  }
  if (SKIPPED_TAGS.has(name)) {
    state.skipDepth += 1;
    return;
  }
  if (state.skipDepth > 0) return;
  if (name === "meta") handleMetaTag(attrs, state.meta);
  if (name === "link") handleLinkTag(attrs, state.meta, baseUrl);
  if (BLOCK_BOUNDARY_TAGS.has(name)) flushCurrentBlock(state);
}

function handleCloseTag(name: string, state: ParseState): void {
  if (name === "head") state.inHead = false;
  if (name === "title") {
    state.inTitle = false;
    return;
  }
  if (name === "script" && state.inJsonLd) {
    collectJsonLd(state.jsonLdBuffer, state.jsonLd);
    state.inJsonLd = false;
    state.jsonLdBuffer = "";
  }
  if (state.skipDepth > 0 && SKIPPED_TAGS.has(name)) {
    state.skipDepth -= 1;
    return;
  }
  if (state.skipDepth === 0 && BLOCK_BOUNDARY_TAGS.has(name)) {
    flushCurrentBlock(state);
  }
}

export function extractArticleFromHtml(
  html: string,
  baseUrl?: string,
): ExtractedArticle {
  const state: ParseState = {
    meta: {
      ogTitle: null,
      description: null,
      ogDescription: null,
      canonicalUrl: null,
    },
    jsonLd: {
      headline: null,
      description: null,
      articleBody: null,
      accessibleForFree: null,
    },
    blocks: [],
    titleText: "",
    currentBlock: "",
    jsonLdBuffer: "",
    inTitle: false,
    inHead: false,
    inJsonLd: false,
    skipDepth: 0,
  };

  const parser = new Parser(
    {
      onopentag(rawName, attrs) {
        handleOpenTag(rawName.toLowerCase(), attrs, state, baseUrl);
      },
      ontext(data) {
        if (state.inJsonLd) {
          state.jsonLdBuffer += data;
        } else if (state.inTitle) {
          state.titleText += data;
        } else if (state.skipDepth === 0 && !state.inHead) {
          state.currentBlock += data;
        }
      },
      onclosetag(rawName) {
        handleCloseTag(rawName.toLowerCase(), state);
      },
    },
    { decodeEntities: true },
  );

  parser.write(html);
  parser.end();
  flushCurrentBlock(state);

  const cleanedTitle = collapseWhitespace(state.titleText);
  const title =
    cleanedTitle.length > 0
      ? cleanedTitle
      : (state.meta.ogTitle ?? state.jsonLd.headline ?? null);
  const description =
    state.meta.description ??
    state.meta.ogDescription ??
    state.jsonLd.description ??
    null;
  const domText = state.blocks.join("\n\n");
  const bestBody =
    state.jsonLd.articleBody !== null &&
    state.jsonLd.articleBody.length > domText.length
      ? state.jsonLd.articleBody
      : domText;

  return {
    title,
    description,
    canonicalUrl: state.meta.canonicalUrl,
    jsonLdHeadline: state.jsonLd.headline,
    jsonLdDescription: state.jsonLd.description,
    jsonLdArticleBody: state.jsonLd.articleBody,
    jsonLdAccessibleForFree: state.jsonLd.accessibleForFree,
    text: bestBody.length > 0 ? bestBody : (description ?? ""),
  };
}

export function isKnownPaywallDomain(host: string): boolean {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/\.+$/u, "")
    .replace(/^www\./u, "");
  return KNOWN_PAYWALL_DOMAINS.some(
    (domain) => normalized === domain || normalized.endsWith(`.${domain}`),
  );
}

export function hasExplicitPaywallSignal(
  status: number,
  html: string,
  extractedText: string,
): boolean {
  if (status === 401 || status === 402 || status === 403) return true;
  if (ACCESSIBLE_FOR_FREE_FALSE_PATTERN.test(html)) return true;
  const combined = `${html}\n${extractedText}`.toLowerCase();
  return PAYWALL_PHRASES.some((phrase) => combined.includes(phrase));
}

export function looksPaywalled(
  status: number,
  host: string,
  html: string,
  extractedText: string,
): boolean {
  if (hasExplicitPaywallSignal(status, html, extractedText)) return true;
  return (
    isKnownPaywallDomain(host) &&
    extractedText.trim().length < PAYWALL_DOMAIN_MIN_FREE_CHARS
  );
}
