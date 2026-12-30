import {
  findEntityRefs,
  type EntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { BoardIndexSchema } from "#shared/contract.ts";
import {
  UpstreamBacklinksPayloadSchema,
  type ArtifactBacklinkItem,
  type ArtifactMentionSource,
  type BoardMentionsResult,
} from "#shared/pagination-procedures.ts";
import { ArtifactsError } from "./errors.ts";
import type { Deps } from "./types.ts";

export const DEFAULT_BACKLINK_TIMEOUT_MS = 2500;
const MAX_BOARD_REFS = 8;
const MAX_COMMENTS_SCANNED = 200;

export type BacklinkFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type BacklinkProvider = {
  readonly name: string;
  readonly fetchForRef: (
    ref: EntityRef,
    limit: number,
    signal: AbortSignal,
  ) => Promise<{
    readonly items: readonly ArtifactBacklinkItem[];
    readonly sources: readonly ArtifactMentionSource[];
  }>;
};

export type BacklinkOptions = {
  readonly trackerApiUrl?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
  readonly providers?: readonly BacklinkProvider[] | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: BacklinkFetch | undefined;
};

/**
 * Extracts unique canonical entity references from a board's text fields
 * (title, description, canvas notes, artifact titles, and thread comments)
 * using `@shepherdjerred/ops-model/entity-refs.ts`.
 */
export function extractBoardEntityRefs(
  texts: readonly string[],
  maxRefs = MAX_BOARD_REFS,
): EntityRef[] {
  const seen = new Set<string>();
  const refs: EntityRef[] = [];
  for (const text of texts) {
    if (text === "") continue;
    for (const match of findEntityRefs(text, { urls: true })) {
      if (seen.has(match.ref.id)) continue;
      seen.add(match.ref.id);
      refs.push(match.ref);
      if (refs.length >= maxRefs) return refs;
    }
  }
  return refs;
}

/**
 * Builds a read-time HTTP backlink provider for Tracker (`/api/mentions`) or
 * Incidents (`/mentions`). Passes `localOnly=1` to avoid cross-service
 * recursion and preserves all upstream source statuses (including partial
 * `unavailable` entries).
 */
export function createHttpBacklinkProvider(options: {
  readonly name: string;
  readonly baseUrl: string;
  readonly path: string;
  readonly fetch?: BacklinkFetch | undefined;
}): BacklinkProvider {
  const base = options.baseUrl.replace(/\/+$/u, "");
  const doFetch: BacklinkFetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  return {
    name: options.name,
    async fetchForRef(ref, limit, signal) {
      const params = new URLSearchParams({
        ref: ref.id,
        limit: String(limit),
        localOnly: "1",
      });
      const response = await doFetch(
        `${base}${options.path}?${params.toString()}`,
        {
          headers: { accept: "application/json" },
          signal,
        },
      );
      if (!response.ok) {
        throw new Error(`HTTP ${String(response.status)} from ${options.name}`);
      }
      const parsed = UpstreamBacklinksPayloadSchema.parse(
        await response.json(),
      );
      const sources: readonly ArtifactMentionSource[] =
        parsed.sources.length > 0
          ? parsed.sources
          : [{ source: options.name, status: "ok", items: parsed.items }];
      return { items: parsed.items, sources };
    },
  };
}

function mergeBacklinkItem(
  target: Map<string, ArtifactBacklinkItem>,
  incoming: ArtifactBacklinkItem,
): void {
  const key = `${incoming.kind}:${incoming.identifier}`;
  const prior = target.get(key);
  if (prior === undefined) {
    target.set(key, incoming);
    return;
  }
  target.set(key, {
    ...prior,
    reasons: [...new Set([...prior.reasons, ...incoming.reasons])],
    snippet: prior.snippet ?? incoming.snippet,
    updatedAt:
      prior.updatedAt >= incoming.updatedAt
        ? prior.updatedAt
        : incoming.updatedAt,
  });
}

function recordSourceState(
  byName: Map<
    string,
    {
      status: "ok" | "unavailable";
      error: string | undefined;
      items: Map<string, ArtifactBacklinkItem>;
    }
  >,
  incoming: ArtifactMentionSource,
): void {
  let state = byName.get(incoming.source);
  if (state === undefined) {
    state = {
      status: incoming.status,
      error: incoming.error,
      items: new Map(),
    };
    byName.set(incoming.source, state);
  } else if (incoming.status === "unavailable") {
    // Never let a later ok result erase an unavailable failure on the same source.
    state.status = "unavailable";
    state.error ??= incoming.error;
  }
  for (const item of incoming.items) {
    mergeBacklinkItem(state.items, item);
  }
}

async function runSingleProviderRef(
  provider: BacklinkProvider,
  ref: EntityRef,
  limit: number,
  timeoutMs: number,
): Promise<{
  readonly items: readonly ArtifactBacklinkItem[];
  readonly sources: readonly ArtifactMentionSource[];
}> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out after ${String(timeoutMs)}ms`));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      provider.fetchForRef(ref, limit, controller.signal),
      timeout,
    ]);
  } catch (error: unknown) {
    const message =
      error instanceof Error && error.message !== ""
        ? error.message
        : "Backlink source unavailable";
    return {
      items: [],
      sources: [
        {
          source: provider.name,
          status: "unavailable",
          error: message,
          items: [],
        },
      ],
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Queries every provider for every extracted entity ref under a bounded
 * per-call timeout. Any timed-out, failing, or partially unavailable upstream
 * source is explicitly returned as `unavailable` (never dropped or treated as
 * empty).
 */
export async function queryBacklinksForRefs(
  refs: readonly EntityRef[],
  providers: readonly BacklinkProvider[],
  options: { readonly limit: number; readonly timeoutMs?: number | undefined },
): Promise<{
  readonly items: ArtifactBacklinkItem[];
  readonly sources: ArtifactMentionSource[];
}> {
  if (refs.length === 0 || providers.length === 0) {
    return { items: [], sources: [] };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_BACKLINK_TIMEOUT_MS;
  const tasks = providers.flatMap((provider) =>
    refs.map((ref) =>
      runSingleProviderRef(provider, ref, options.limit, timeoutMs),
    ),
  );
  const settled = await Promise.all(tasks);

  const byItem = new Map<string, ArtifactBacklinkItem>();
  const bySource = new Map<
    string,
    {
      status: "ok" | "unavailable";
      error: string | undefined;
      items: Map<string, ArtifactBacklinkItem>;
    }
  >();

  for (const result of settled) {
    for (const item of result.items) mergeBacklinkItem(byItem, item);
    for (const source of result.sources) recordSourceState(bySource, source);
  }

  const items = [...byItem.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, options.limit);

  const sources: ArtifactMentionSource[] = [...bySource.entries()].map(
    ([source, state]) => ({
      source,
      status: state.status,
      ...(state.error === undefined ? {} : { error: state.error }),
      items: [...state.items.values()].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      ),
    }),
  );

  return { items, sources };
}

function buildConfiguredProviders(
  options: BacklinkOptions | undefined,
): readonly BacklinkProvider[] {
  const providers: BacklinkProvider[] = [];
  if (options?.trackerApiUrl !== undefined && options.trackerApiUrl !== "") {
    providers.push(
      createHttpBacklinkProvider({
        name: "tracker",
        baseUrl: options.trackerApiUrl,
        path: "/api/mentions",
        fetch: options.fetch,
      }),
    );
  }
  if (
    options?.incidentsApiUrl !== undefined &&
    options.incidentsApiUrl !== ""
  ) {
    providers.push(
      createHttpBacklinkProvider({
        name: "incidents",
        baseUrl: options.incidentsApiUrl,
        path: "/mentions",
        fetch: options.fetch,
      }),
    );
  }
  if (options?.providers !== undefined) {
    providers.push(...options.providers);
  }
  return providers;
}

export function createBoardMentions(deps: Deps, backlinks?: BacklinkOptions) {
  const providers = buildConfiguredProviders(backlinks);
  const timeoutMs = backlinks?.timeoutMs ?? DEFAULT_BACKLINK_TIMEOUT_MS;

  return {
    async forBoard(input: {
      readonly slug: string;
      readonly limit: number;
    }): Promise<BoardMentionsResult> {
      const board = await deps.db.board.findUnique({
        where: { slug: input.slug },
        select: { id: true, title: true, description: true, index: true },
      });
      if (board === null) {
        throw new ArtifactsError("NOT_FOUND", "Board not found");
      }

      const [artifacts, comments] = await Promise.all([
        deps.db.artifact.findMany({
          where: { boardId: board.id, deletedAt: null },
          select: {
            title: true,
            currentVersion: { select: { note: true } },
          },
        }),
        deps.db.comment.findMany({
          where: { thread: { boardId: board.id } },
          select: { body: true },
          orderBy: { createdAt: "desc" },
          take: MAX_COMMENTS_SCANNED,
        }),
      ]);

      const parsedIndex = BoardIndexSchema.safeParse(board.index);
      const noteTexts = parsedIndex.success
        ? Object.values(parsedIndex.data.notes).flatMap((note) =>
            note.type === "sticky" || note.type === "title" ? [note.text] : [],
          )
        : [];

      const texts: string[] = [
        board.title,
        board.description,
        ...noteTexts,
        ...artifacts.flatMap((artifact) => [
          artifact.title,
          artifact.currentVersion?.note ?? "",
        ]),
        ...comments.map((comment) => comment.body),
      ];

      const refs = extractBoardEntityRefs(texts);
      const { items, sources } = await queryBacklinksForRefs(refs, providers, {
        limit: input.limit,
        timeoutMs,
      });

      return {
        slug: input.slug,
        refs: refs.map((ref) => ref.id),
        items,
        sources,
      };
    },
  };
}
