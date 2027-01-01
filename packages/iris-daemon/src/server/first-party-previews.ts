import { z } from "zod";
import { artifactsHeaders } from "#src/node/artifacts-client.ts";

export type FirstPartyLinkPreview = {
  readonly url: string;
  readonly service:
    | "artifacts"
    | "tracker"
    | "forum"
    | "facet"
    | "hub"
    | "delivery"
    | "errors"
    | "flags"
    | "llm-gateway";
  readonly serviceLabel: string;
  readonly key: string;
  readonly title: string;
  readonly status?: string;
  readonly statusTone?: "neutral" | "accent" | "success" | "warn" | "danger";
  readonly meta?: string;
  readonly live: boolean;
};

const FETCH_TIMEOUT_MS = 1800;
const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 200;

const TrackerIssueRespSchema = z.object({
  result: z.object({
    data: z.object({
      identifier: z.string(),
      title: z.string(),
      kind: z.string().nullable().optional(),
      state: z
        .object({ name: z.string(), type: z.string() })
        .nullable()
        .optional(),
      project: z.object({ name: z.string() }).nullable().optional(),
    }),
  }),
});

const TrackerForumRespSchema = z.object({
  result: z.object({
    data: z.object({
      id: z.string(),
      shortId: z.string().nullable().optional(),
      title: z.string(),
      kind: z.string().nullable().optional(),
      status: z.string().nullable().optional(),
    }),
  }),
});

const ArtifactDetailRespSchema = z.object({
  result: z.object({
    data: z.object({
      id: z.string(),
      title: z.string(),
      kind: z.string().optional(),
      versionCount: z.number().optional(),
      openCommentCount: z.number().nullable().optional(),
    }),
  }),
});

const BoardDetailRespSchema = z.object({
  result: z.object({
    data: z.object({
      board: z.object({
        slug: z.string(),
        title: z.string(),
        artifactCount: z.number().optional(),
      }),
    }),
  }),
});

type CacheEntry = {
  readonly expiresAt: number;
  readonly value: FirstPartyLinkPreview | null;
};

const previewCache = new Map<string, CacheEntry>();

function stateToneForTracker(
  stateType: string | undefined,
): "neutral" | "accent" | "success" | "warn" | "danger" {
  if (stateType === "completed") return "success";
  if (stateType === "started") return "accent";
  if (stateType === "canceled") return "danger";
  if (stateType === "triage") return "warn";
  return "neutral";
}

async function fetchJsonWithTimeout(
  url: string,
  headers?: Readonly<Record<string, string>>,
): Promise<unknown> {
  const res = await fetch(url, {
    ...(headers === undefined ? {} : { headers }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  return res.json();
}

async function resolveTrackerIssuePreview(
  cleanUrl: string,
  identifier: string,
): Promise<FirstPartyLinkPreview | null> {
  const input = encodeURIComponent(JSON.stringify({ identifier }));
  const raw = await fetchJsonWithTimeout(
    `https://tracker.tailnet-1a49.ts.net/trpc/issues.byIdentifier?input=${input}`,
  );
  const parsed = TrackerIssueRespSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data.result.data;
  const metaParts: string[] = [];
  if (d.project?.name !== undefined && d.project.name !== "") {
    metaParts.push(d.project.name);
  }
  if (d.kind !== null && d.kind !== undefined && d.kind !== "") {
    metaParts.push(d.kind);
  }
  return {
    url: cleanUrl,
    service: "tracker",
    serviceLabel: "Tracker",
    key: d.identifier,
    title: d.title,
    ...(d.state?.name === undefined ? {} : { status: d.state.name }),
    statusTone: stateToneForTracker(d.state?.type),
    ...(metaParts.length === 0 ? {} : { meta: metaParts.join(" · ") }),
    live: true,
  };
}

async function resolveTrackerForumPreview(
  cleanUrl: string,
  ref: string,
): Promise<FirstPartyLinkPreview | null> {
  const input = encodeURIComponent(JSON.stringify({ id: ref }));
  const raw = await fetchJsonWithTimeout(
    `https://tracker.tailnet-1a49.ts.net/trpc/forum.byId?input=${input}`,
  );
  const parsed = TrackerForumRespSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data.result.data;
  return {
    url: cleanUrl,
    service: "forum",
    serviceLabel: "Forum",
    key: d.shortId ?? ref.slice(0, 8),
    title: d.title,
    ...(d.status === null || d.status === undefined
      ? {}
      : { status: d.status }),
    statusTone: d.status === "resolved" ? "success" : "accent",
    ...(d.kind === null || d.kind === undefined ? {} : { meta: d.kind }),
    live: true,
  };
}

async function resolveTrackerPreview(
  cleanUrl: string,
  pathname: string,
): Promise<FirstPartyLinkPreview | null> {
  const issueMatch = /^\/issues\/([A-Z]{2,6}-\d+)\b/iu.exec(pathname);
  if (issueMatch?.[1] !== undefined) {
    return resolveTrackerIssuePreview(cleanUrl, issueMatch[1].toUpperCase());
  }
  const forumMatch = /^\/forum\/(FM-\d+|[0-9a-f-]{36})\b/iu.exec(pathname);
  if (forumMatch?.[1] !== undefined) {
    return resolveTrackerForumPreview(cleanUrl, forumMatch[1]);
  }
  return null;
}

async function resolveSingleArtifactPreview(
  cleanUrl: string,
  id: string,
  headers: Readonly<Record<string, string>>,
): Promise<FirstPartyLinkPreview | null> {
  const input = encodeURIComponent(JSON.stringify({ id }));
  const raw = await fetchJsonWithTimeout(
    `https://artifacts.tailnet-1a49.ts.net/trpc/artifacts.get?input=${input}`,
    headers,
  );
  const parsed = ArtifactDetailRespSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data.result.data;
  const metaParts: string[] = [];
  if (d.versionCount !== undefined) {
    metaParts.push(`v${String(d.versionCount)}`);
  }
  if ((d.openCommentCount ?? 0) > 0) {
    metaParts.push(`${String(d.openCommentCount)} open`);
  }
  return {
    url: cleanUrl,
    service: "artifacts",
    serviceLabel: "Artifacts",
    key: d.id.slice(0, 12),
    title: d.title,
    ...(d.kind === undefined ? {} : { status: d.kind }),
    statusTone: "accent",
    ...(metaParts.length === 0 ? {} : { meta: metaParts.join(" · ") }),
    live: true,
  };
}

async function resolveBoardPreview(
  cleanUrl: string,
  slug: string,
  headers: Readonly<Record<string, string>>,
): Promise<FirstPartyLinkPreview | null> {
  const input = encodeURIComponent(JSON.stringify({ slug }));
  const raw = await fetchJsonWithTimeout(
    `https://artifacts.tailnet-1a49.ts.net/trpc/boards.get?input=${input}`,
    headers,
  );
  const parsed = BoardDetailRespSchema.safeParse(raw);
  if (!parsed.success) return null;
  const b = parsed.data.result.data.board;
  return {
    url: cleanUrl,
    service: "artifacts",
    serviceLabel: "Artifacts",
    key: b.slug,
    title: b.title,
    status: "Board",
    statusTone: "accent",
    ...(b.artifactCount === undefined
      ? {}
      : {
          meta: `${String(b.artifactCount)} ${b.artifactCount === 1 ? "item" : "items"}`,
        }),
    live: true,
  };
}

async function resolveArtifactsPreview(
  cleanUrl: string,
  pathname: string,
  token: string,
): Promise<FirstPartyLinkPreview | null> {
  const headers = artifactsHeaders(token);
  const artMatch = /^\/a\/([\w.-]+)\b/iu.exec(pathname);
  if (artMatch?.[1] !== undefined) {
    return resolveSingleArtifactPreview(cleanUrl, artMatch[1], headers);
  }
  const boardMatch = /^\/b\/([\w.-]+)\b/iu.exec(pathname);
  if (boardMatch?.[1] !== undefined) {
    return resolveBoardPreview(cleanUrl, boardMatch[1], headers);
  }
  return null;
}

async function resolveOnePreview(
  rawUrl: string,
  artifactsToken: string,
): Promise<FirstPartyLinkPreview | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  const cleanUrl = parsed.toString();

  const cached = previewCache.get(cleanUrl);
  const now = Date.now();
  if (cached !== undefined && cached.expiresAt > now) {
    return cached.value;
  }

  let value: FirstPartyLinkPreview | null = null;
  try {
    if (host === "tracker.tailnet-1a49.ts.net") {
      value = await resolveTrackerPreview(cleanUrl, parsed.pathname);
    } else if (host === "artifacts.tailnet-1a49.ts.net") {
      value = await resolveArtifactsPreview(
        cleanUrl,
        parsed.pathname,
        artifactsToken,
      );
    }
  } catch {
    value = null;
  }

  if (previewCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey !== undefined) previewCache.delete(oldestKey);
  }
  previewCache.set(cleanUrl, { expiresAt: now + CACHE_TTL_MS, value });
  return value;
}

export async function fetchFirstPartyPreviews(
  urls: readonly string[],
  artifactsToken: string,
): Promise<readonly FirstPartyLinkPreview[]> {
  const unique = [...new Set(urls)].slice(0, 8);
  const results = await Promise.all(
    unique.map((u) => resolveOnePreview(u, artifactsToken)),
  );
  const out: FirstPartyLinkPreview[] = [];
  for (const item of results) {
    if (item !== null) out.push(item);
  }
  return out;
}
