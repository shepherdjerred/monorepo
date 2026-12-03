import {
  ChampionTipsFileSchema,
  championTipsPath,
  type ChampionTipsFile,
} from "#src/tips/output/champion-tips.ts";

/**
 * Where the site origin serves the generated tips: `<root>/index.json` and
 * `<root>/champions/<ChampionKey>.json`. The build emits them from
 * `src/tips/generated/` and the dev and preview servers serve them from the
 * same place, so no page bundles a tips file into JavaScript.
 */
export const TIPS_CONTENT_ROOT = "/content/v1/tips";

/** The tips file could not be fetched; `status` is the HTTP status, 0 for a network failure. */
export class ChampionTipsLoadError extends Error {
  readonly status: number;
  constructor(key: string, status: number) {
    super(`Tips for ${key} failed to load (HTTP ${String(status)})`);
    this.name = "ChampionTipsLoadError";
    this.status = status;
  }
}

export type ChampionTipsFetcher = (
  url: string,
  init: { signal: AbortSignal | null },
) => Promise<Response>;

/** Files already read, by champion key; `undefined` is a champion with no file. */
export type ChampionTipsCache = Map<string, ChampionTipsFile | undefined>;

export type LoadChampionTipsOptions = {
  signal?: AbortSignal | undefined;
  /** Override the content root; defaults to the site origin's. */
  root?: string | undefined;
  /** Override `fetch`; defaults to the global one. */
  fetcher?: ChampionTipsFetcher | undefined;
  /** Override the cache; defaults to one shared by the page's session. */
  cache?: ChampionTipsCache | undefined;
};

const sessionCache: ChampionTipsCache = new Map();

/**
 * One champion's generated tips file. The matrix is pruned to the champions
 * played in a lane, so a champion with no file (HTTP 404) has no tips and
 * answers `undefined`. Any other failed download, or a network failure, is an
 * expected boundary error and throws `ChampionTipsLoadError`, as does a
 * body that fails to finish downloading; an aborted
 * request rethrows the abort. A file that does not match its schema, or whose
 * champion is not the one asked for, is a broken contract and throws.
 * Successful answers, including "no file", are kept for the session.
 */
export async function loadChampionTips(
  key: string,
  options: LoadChampionTipsOptions = {},
): Promise<ChampionTipsFile | undefined> {
  const cache = options.cache ?? sessionCache;
  if (cache.has(key)) return cache.get(key);
  const root = options.root ?? TIPS_CONTENT_ROOT;
  const fetcher = options.fetcher ?? fetch;
  const signal = options.signal ?? null;
  const url = `${root}/${championTipsPath(encodeURIComponent(key))}`;
  let response: Response;
  try {
    response = await fetcher(url, { signal });
  } catch (error) {
    if (signal?.aborted === true) throw error;
    if (error instanceof TypeError) throw new ChampionTipsLoadError(key, 0);
    throw error;
  }
  if (response.status === 404) {
    cache.set(key, undefined);
    return undefined;
  }
  if (!response.ok) throw new ChampionTipsLoadError(key, response.status);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // A connection that drops mid-body rejects with a TypeError: the same
    // expected download failure as one that drops before the headers.
    if (signal?.aborted === true) throw error;
    if (error instanceof TypeError) throw new ChampionTipsLoadError(key, 0);
    throw error;
  }
  const file = ChampionTipsFileSchema.parse(body);
  if (file.champion !== key) {
    throw new Error(`${url} holds tips for ${file.champion}, expected ${key}`);
  }
  cache.set(key, file);
  return file;
}
