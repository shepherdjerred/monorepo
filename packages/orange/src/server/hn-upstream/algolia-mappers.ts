import { extractDomain } from "@shepherdjerred/orange/shared/links.ts";
import type { SearchQueryInput } from "@shepherdjerred/orange/shared/types.ts";
import {
  DETAIL_ITEM_TYPES,
  RANGE_DAYS,
  type AlgoliaRawItem,
  type AlgoliaSearchHitRaw,
} from "./algolia-schemas.ts";
import { parseHnHtmlToBlocks } from "./rich-text.ts";
import type {
  UpstreamComment,
  UpstreamItemDetail,
  UpstreamSearchHit,
  UpstreamStory,
} from "./types.ts";

export const SECONDS_PER_DAY = 86_400;
export const DEFAULT_HITS_PER_PAGE = 30;

function toStoryItemType(tags: readonly string[]): "story" | "job" | "poll" {
  if (tags.includes("job")) return "job";
  if (tags.includes("poll")) return "poll";
  return "story";
}

function mapAlgoliaComment(
  node: AlgoliaRawItem,
  fallbackParentId: number,
): UpstreamComment {
  const children = (node.children ?? []).map((child) =>
    mapAlgoliaComment(child, node.id),
  );
  const deleted =
    node.author === null && (node.text === null || node.text.length === 0);
  return {
    id: node.id,
    parentId: node.parent_id ?? fallbackParentId,
    by: deleted ? null : node.author,
    time: node.created_at_i,
    blocks: deleted ? [] : parseHnHtmlToBlocks(node.text),
    deleted,
    dead: false,
    children,
  };
}

function countComments(comments: readonly UpstreamComment[]): number {
  let total = 0;
  for (const comment of comments) {
    if (!comment.deleted) total += 1;
    total += countComments(comment.children);
  }
  return total;
}

function parseHitId(objectId: string): number | null {
  const parsed = Number.parseInt(objectId, 10);
  return Number.isNaN(parsed) || parsed <= 0 ? null : parsed;
}

function isCommentHit(hit: AlgoliaSearchHitRaw): boolean {
  if ((hit._tags ?? []).includes("comment")) return true;
  const hasComment =
    hit.comment_text !== null && hit.comment_text !== undefined;
  return hasComment && (hit.title === null || hit.title === undefined);
}

function nonEmptyUrl(raw: string | null | undefined): string | null {
  return raw !== null && raw !== undefined && raw.length > 0 ? raw : null;
}

export function mapAlgoliaItemToDetail(
  parsed: AlgoliaRawItem,
): UpstreamItemDetail {
  const comments = (parsed.children ?? []).map((c) =>
    mapAlgoliaComment(c, parsed.id),
  );
  const url = nonEmptyUrl(parsed.url);
  const pollOptions =
    parsed.options !== undefined && parsed.options.length > 0
      ? parsed.options.map((opt) => ({
          id: opt.id,
          text: opt.text ?? opt.title ?? "",
          points: opt.points ?? 0,
        }))
      : undefined;
  return {
    id: parsed.id,
    title: parsed.title ?? "",
    url,
    domain: extractDomain(url),
    by: parsed.author ?? "[deleted]",
    score: parsed.points ?? 0,
    descendants: countComments(comments),
    time: parsed.created_at_i,
    itemType: DETAIL_ITEM_TYPES[parsed.type] ?? "story",
    parentId: parsed.parent_id ?? null,
    storyId: parsed.story_id ?? null,
    storyTitle: parsed.type === "comment" ? (parsed.title ?? null) : null,
    ...(pollOptions === undefined ? {} : { pollOptions }),
    textBlocks: parseHnHtmlToBlocks(parsed.text),
    comments,
    source: "algolia",
  };
}

function mapSearchHit(hit: AlgoliaSearchHitRaw): UpstreamSearchHit | null {
  const id = parseHitId(hit.objectID);
  if (id === null) return null;
  const kind: "story" | "comment" = isCommentHit(hit) ? "comment" : "story";
  const url = nonEmptyUrl(hit.url ?? hit.story_url);
  return {
    id,
    kind,
    title: hit.title ?? null,
    storyId: hit.story_id ?? (kind === "story" ? id : null),
    storyTitle: hit.story_title ?? hit.title ?? null,
    url,
    domain: extractDomain(url),
    by: hit.author ?? "[deleted]",
    points: hit.points ?? null,
    numComments: hit.num_comments ?? null,
    time: hit.created_at_i,
    commentBlocks:
      kind === "comment" ? parseHnHtmlToBlocks(hit.comment_text) : [],
  };
}

export function mapSearchHits(
  rawHits: readonly AlgoliaSearchHitRaw[],
): UpstreamSearchHit[] {
  const hits: UpstreamSearchHit[] = [];
  for (const rawHit of rawHits) {
    const mapped = mapSearchHit(rawHit);
    if (mapped !== null) hits.push(mapped);
  }
  return hits;
}

export function mapHitToStory(hit: AlgoliaSearchHitRaw): UpstreamStory | null {
  const id = parseHitId(hit.objectID);
  const title = hit.title ?? hit.story_title ?? "";
  if (id === null || title.length === 0) return null;
  const url = nonEmptyUrl(hit.url ?? hit.story_url);
  return {
    id,
    title,
    url,
    domain: extractDomain(url),
    by: hit.author ?? "[deleted]",
    score: hit.points ?? 0,
    descendants: hit.num_comments ?? 0,
    time: hit.created_at_i,
    itemType: toStoryItemType(hit._tags ?? []),
    dead: false,
    textBlocks: parseHnHtmlToBlocks(hit.story_text),
  };
}

export function parseUtcDayWindow(dayIso: string): {
  readonly startSec: number;
  readonly endSec: number;
} {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(dayIso.trim());
  if (match === null)
    throw new RangeError(`Invalid UTC day ISO string: ${dayIso}`);
  const startMs = Date.UTC(
    Number.parseInt(match[1] ?? "", 10),
    Number.parseInt(match[2] ?? "", 10) - 1,
    Number.parseInt(match[3] ?? "", 10),
  );
  if (Number.isNaN(startMs))
    throw new TypeError(`Invalid UTC calendar date: ${dayIso}`);
  const startSec = Math.floor(startMs / 1000);
  return { startSec, endSec: startSec + SECONDS_PER_DAY };
}

export function buildSearchParams(
  input: SearchQueryInput,
  nowSec: number,
): URLSearchParams {
  const params = new URLSearchParams({
    query: input.q,
    page: String(input.page),
    hitsPerPage: String(DEFAULT_HITS_PER_PAGE),
  });
  const tags: string[] = [
    input.type === "all" ? "(story,comment)" : input.type,
  ];
  if (input.author !== undefined && input.author.length > 0)
    tags.push(`author_${input.author}`);
  params.set("tags", tags.join(","));
  const numericFilters: string[] = [];
  if (input.range !== "all") {
    numericFilters.push(
      `created_at_i>${String(nowSec - RANGE_DAYS[input.range] * SECONDS_PER_DAY)}`,
    );
  }
  if (input.minPoints !== undefined && input.minPoints > 0) {
    numericFilters.push(`points>=${String(input.minPoints)}`);
  }
  if (numericFilters.length > 0)
    params.set("numericFilters", numericFilters.join(","));
  return params;
}
