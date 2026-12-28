import { z } from "zod";
import { extractDomain } from "@shepherdjerred/orange/shared/links.ts";
import { parseHnHtmlToBlocks } from "./rich-text.ts";
import type {
  UpstreamComment,
  UpstreamItemDetail,
  UpstreamStory,
} from "./types.ts";

const MAX_CONCURRENCY = 15;
const MAX_COMMENT_DEPTH = 12;
const MAX_COMMENTS = 150;

export const FirebaseItemSchema = z
  .object({
    id: z.number().int().positive(),
    type: z.enum(["story", "comment", "job", "poll", "pollopt"]).optional(),
    by: z.string().optional(),
    time: z.number().int().nonnegative().optional(),
    title: z.string().optional(),
    text: z.string().optional(),
    url: z.string().optional(),
    score: z.number().int().optional(),
    descendants: z.number().int().nonnegative().optional(),
    parent: z.number().int().positive().optional(),
    parts: z.array(z.number().int().positive()).optional(),
    kids: z.array(z.number().int().positive()).optional(),
    dead: z.boolean().optional(),
    deleted: z.boolean().optional(),
  })
  .nullable();

export type FirebaseItem = NonNullable<z.infer<typeof FirebaseItemSchema>>;

async function mapWithConcurrency<TInput, TOutput>(
  items: readonly TInput[],
  maxConcurrency: number,
  worker: (item: TInput) => Promise<TOutput>,
): Promise<TOutput[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Map<number, TOutput>();
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        const output = await worker(item);
        results.set(current, output);
      }
    }
  }

  const workerCount = Math.min(Math.max(1, maxConcurrency), items.length);
  const workers: Promise<void>[] = [];
  for (let idx = 0; idx < workerCount; idx += 1) {
    workers.push(runWorker());
  }
  await Promise.all(workers);

  const ordered: TOutput[] = [];
  for (let idx = 0; idx < items.length; idx += 1) {
    const value = results.get(idx);
    if (value !== undefined) {
      ordered.push(value);
    }
  }
  return ordered;
}

function nonEmptyUrl(raw: string | undefined): string | null {
  return raw !== undefined && raw.length > 0 ? raw : null;
}

function toStoryItemType(
  rawType: FirebaseItem["type"],
): "story" | "job" | "poll" {
  if (rawType === "job") return "job";
  if (rawType === "poll") return "poll";
  return "story";
}

function toDetailItemType(
  rawType: FirebaseItem["type"],
): "story" | "job" | "poll" | "comment" {
  if (rawType === "job") return "job";
  if (rawType === "poll") return "poll";
  if (rawType === "comment") return "comment";
  return "story";
}

function firebaseItemToStory(item: FirebaseItem): UpstreamStory | null {
  if (item.deleted === true) {
    return null;
  }
  if (item.type === "comment" || item.type === "pollopt") {
    return null;
  }
  const title = item.title ?? "";
  if (title.length === 0) {
    return null;
  }
  const url = nonEmptyUrl(item.url);
  return {
    id: item.id,
    title,
    url,
    domain: extractDomain(url),
    by: item.by ?? "[deleted]",
    score: item.score ?? 0,
    descendants: item.descendants ?? 0,
    time: item.time ?? 0,
    itemType: toStoryItemType(item.type),
    dead: item.dead === true,
    textBlocks: parseHnHtmlToBlocks(item.text),
  };
}

async function fetchItemSafe(
  getItem: (itemId: number) => Promise<FirebaseItem | null>,
  itemId: number,
): Promise<FirebaseItem | null> {
  try {
    return await getItem(itemId);
  } catch {
    return null;
  }
}

export async function loadFirebaseStoriesByIds(
  ids: readonly number[],
  getItem: (itemId: number) => Promise<FirebaseItem | null>,
): Promise<readonly UpstreamStory[]> {
  const rawItems = await mapWithConcurrency(ids, MAX_CONCURRENCY, (id) =>
    fetchItemSafe(getItem, id),
  );
  const stories: UpstreamStory[] = [];
  for (const rawItem of rawItems) {
    if (rawItem === null) continue;
    const story = firebaseItemToStory(rawItem);
    if (story !== null) {
      stories.push(story);
    }
  }
  return stories;
}

function assembleCommentTree(
  kidIds: readonly number[],
  parentId: number,
  itemsById: ReadonlyMap<number, FirebaseItem>,
  depth: number,
): UpstreamComment[] {
  if (depth > MAX_COMMENT_DEPTH) {
    return [];
  }
  const comments: UpstreamComment[] = [];
  for (const kidId of kidIds) {
    const item = itemsById.get(kidId);
    if (item === undefined || item.type === "pollopt") {
      continue;
    }
    const children = assembleCommentTree(
      item.kids ?? [],
      item.id,
      itemsById,
      depth + 1,
    );
    const deleted = item.deleted === true;
    const dead = item.dead === true;
    comments.push({
      id: item.id,
      parentId: item.parent ?? parentId,
      by: deleted ? null : (item.by ?? null),
      time: item.time ?? 0,
      blocks: deleted ? [] : parseHnHtmlToBlocks(item.text),
      deleted,
      dead,
      children,
    });
  }
  return comments;
}

function recordFetchedItems(
  fetched: readonly (FirebaseItem | null)[],
  itemsById: Map<number, FirebaseItem>,
): void {
  for (const item of fetched) {
    if (item !== null) {
      itemsById.set(item.id, item);
    }
  }
}

function pushUnseenKids(
  kids: readonly number[] | undefined,
  itemsById: ReadonlyMap<number, FirebaseItem>,
  nextLevel: number[],
  remainingBudget: number,
): boolean {
  if (kids === undefined) return false;
  for (const kidId of kids) {
    if (nextLevel.length >= remainingBudget) {
      return true;
    }
    if (!itemsById.has(kidId)) {
      nextLevel.push(kidId);
    }
  }
  return false;
}

function collectNextLevelKids(
  fetched: readonly (FirebaseItem | null)[],
  itemsById: Map<number, FirebaseItem>,
  remainingBudget: number,
): number[] {
  const nextLevel: number[] = [];
  for (const item of fetched) {
    if (item === null) continue;
    itemsById.set(item.id, item);
    if (pushUnseenKids(item.kids, itemsById, nextLevel, remainingBudget)) {
      return nextLevel;
    }
  }
  return nextLevel;
}

async function fetchCommentTreeItems(
  rootKids: readonly number[],
  getItem: (itemId: number) => Promise<FirebaseItem | null>,
): Promise<Map<number, FirebaseItem>> {
  const itemsById = new Map<number, FirebaseItem>();
  let remaining = MAX_COMMENTS;
  let currentLevel = rootKids.slice(0, remaining);
  remaining -= currentLevel.length;

  for (let depth = 0; depth <= MAX_COMMENT_DEPTH; depth += 1) {
    if (currentLevel.length === 0) {
      break;
    }
    const fetched = await mapWithConcurrency(
      currentLevel,
      MAX_CONCURRENCY,
      (id) => fetchItemSafe(getItem, id),
    );
    if (depth === MAX_COMMENT_DEPTH || remaining <= 0) {
      recordFetchedItems(fetched, itemsById);
      break;
    }
    currentLevel = collectNextLevelKids(fetched, itemsById, remaining);
    remaining -= currentLevel.length;
  }
  return itemsById;
}

function buildRootDetail(
  root: FirebaseItem,
  itemsById: ReadonlyMap<number, FirebaseItem>,
  pollOptions?: readonly {
    readonly id: number;
    readonly text: string;
    readonly points: number;
  }[],
): UpstreamItemDetail {
  const url = nonEmptyUrl(root.url);
  const comments = assembleCommentTree(root.kids ?? [], root.id, itemsById, 0);
  return {
    id: root.id,
    title: root.title ?? "",
    url,
    domain: extractDomain(url),
    by: root.by ?? "[deleted]",
    score: root.score ?? 0,
    descendants: root.descendants ?? itemsById.size,
    time: root.time ?? 0,
    itemType: toDetailItemType(root.type),
    dead: root.dead === true,
    parentId: root.parent ?? null,
    storyId: null,
    storyTitle: null,
    ...(pollOptions !== undefined && pollOptions.length > 0
      ? { pollOptions }
      : {}),
    textBlocks: parseHnHtmlToBlocks(root.text),
    comments,
    source: "firebase",
  };
}

export async function loadFirebaseItemDetailFallback(
  itemId: number,
  getItem: (itemId: number) => Promise<FirebaseItem | null>,
): Promise<UpstreamItemDetail | null> {
  const root = await getItem(itemId);
  if (root === null || root.type === "pollopt") {
    return null;
  }
  const [itemsById, rawParts] = await Promise.all([
    fetchCommentTreeItems(root.kids ?? [], getItem),
    root.parts === undefined
      ? Promise.resolve([])
      : mapWithConcurrency(root.parts, MAX_CONCURRENCY, getItem),
  ]);
  const pollOptions = rawParts.flatMap((part) =>
    part === null || part.deleted === true
      ? []
      : [{ id: part.id, text: part.text ?? "", points: part.score ?? 0 }],
  );
  return buildRootDetail(root, itemsById, pollOptions);
}
