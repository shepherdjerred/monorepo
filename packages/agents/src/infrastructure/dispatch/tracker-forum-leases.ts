import { z } from "zod";
import { RESOURCE_LOCKS } from "@shepherdjerred/agent-identity/dispatch-contract";
import type {
  ForumLeasesSource,
  ForumResourceLease,
} from "#domain/dispatch/ports.ts";
import type { FetchLike } from "#infrastructure/llm-gateway-usage.ts";

const DEFAULT_FORUM_TIMEOUT_MS = 2500;
const DEFAULT_KNOWN_MACHINES = ["karpathy", "macbook", "desktop", "jobs"];

const ForumPostItemSchema = z.object({
  identifier: z.string().optional(),
  kind: z.string().optional(),
  state: z.string().optional(),
  expired: z.boolean().optional(),
  title: z.string().default(""),
  body: z.string().default(""),
  scopes: z.array(z.string()).default([]),
});

const ForumListEnvelopeSchema = z.object({
  result: z
    .object({
      data: z
        .union([
          z.array(ForumPostItemSchema),
          z.object({ items: z.array(ForumPostItemSchema) }),
        ])
        .optional(),
    })
    .optional(),
});

type ForumPostItem = z.infer<typeof ForumPostItemSchema>;

export type TrackerForumLeasesSourceOptions = {
  readonly trackerApiUrl?: string | undefined;
  readonly workerIds?: readonly string[] | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: FetchLike | undefined;
};

function extractMentionedMachines(
  text: string,
  scopes: readonly string[],
  knownMachines: readonly string[],
): string[] {
  const found = new Set<string>();
  const lower = text.toLowerCase();

  for (const scope of scopes) {
    const match = /^(?:host|machine|worker):([\w.-]+)$/iu.exec(scope.trim());
    if (match?.[1] !== undefined) {
      found.add(match[1].toLowerCase());
    }
  }

  for (const machine of knownMachines) {
    const normalized = machine.toLowerCase();
    if (lower.includes(normalized)) {
      found.add(normalized);
    }
  }

  return [...found];
}

function extractMentionedLocks(text: string): string[] {
  const lower = text.toLowerCase();
  return RESOURCE_LOCKS.filter((lock) => lower.includes(lock));
}

function collectPostLeases(
  post: ForumPostItem,
  knownMachines: readonly string[],
  seen: Set<string>,
): ForumResourceLease[] {
  if (post.kind !== undefined && post.kind !== "notice") return [];
  if (post.state !== undefined && post.state !== "open") return [];
  if (post.expired === true) return [];

  const combined = `${post.title}\n${post.body}\n${post.scopes.join(" ")}`;
  const locks = extractMentionedLocks(combined);
  if (locks.length === 0) return [];

  const machines = extractMentionedMachines(
    combined,
    post.scopes,
    knownMachines,
  );
  const meta = {
    ...(post.identifier === undefined
      ? {}
      : { noticeIdentifier: post.identifier }),
    ...(post.title.length > 0 ? { title: post.title } : {}),
  };

  const out: ForumResourceLease[] = [];
  for (const machineId of machines) {
    for (const lock of locks) {
      const key = `${machineId}\u0000${lock}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ machineId, lock, ...meta });
    }
  }
  return out;
}

export function extractForumResourceLeases(
  posts: readonly ForumPostItem[],
  workerIds: readonly string[] = [],
): ForumResourceLease[] {
  const knownMachines = [...new Set([...DEFAULT_KNOWN_MACHINES, ...workerIds])];
  const seen = new Set<string>();
  return posts.flatMap((post) => collectPostLeases(post, knownMachines, seen));
}

export function createTrackerForumLeasesSource(
  options: TrackerForumLeasesSourceOptions = {},
): ForumLeasesSource {
  const baseUrl = options.trackerApiUrl?.trim();
  if (baseUrl === undefined || baseUrl.length === 0) {
    return { listLeases: () => Promise.resolve([]) };
  }

  const workerIds = options.workerIds ?? [];
  const timeoutMs = options.timeoutMs ?? DEFAULT_FORUM_TIMEOUT_MS;
  const doFetch: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const queryInput = encodeURIComponent(
    JSON.stringify({ kind: "notice", state: "active", limit: 100 }),
  );
  const endpoint = `${baseUrl.replace(/\/+$/u, "")}/trpc/forum.list?input=${queryInput}`;

  return {
    async listLeases(): Promise<readonly ForumResourceLease[]> {
      try {
        const response = await doFetch(endpoint, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return [];
        }
        const raw: unknown = await response.json();
        const parsed = ForumListEnvelopeSchema.safeParse(raw);
        if (!parsed.success) return [];
        const data = parsed.data.result?.data;
        if (data === undefined) return [];
        const items = Array.isArray(data) ? data : data.items;
        return extractForumResourceLeases(items, workerIds);
      } catch {
        return [];
      }
    },
  };
}
