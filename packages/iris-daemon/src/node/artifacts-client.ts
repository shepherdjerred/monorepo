import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  buildFilteredHostEnvBase,
  spawnAndCapture,
  type CapturedSpawn,
} from "#src/node/spawn-capture.ts";

export const ARTIFACTS_BASE_URL = "https://artifacts.tailnet-1a49.ts.net";

const FETCH_TIMEOUT_MS = 3000;
const PUBLISH_TIMEOUT_MS = 30_000;
const DEFAULT_BOARD_SLUG = "iris-library";

const ARTIFACTS_ACTOR_HEADER = Buffer.from(
  JSON.stringify({ key: "iris:jobs", kind: "agent", name: "Iris" }),
  "utf8",
).toString("base64");

/** Who Iris is, and its limited token once one is configured. */
export function artifactsHeaders(token: string): Record<string, string> {
  return {
    "X-Artifacts-Actor": ARTIFACTS_ACTOR_HEADER,
    ...(token === "" ? {} : { Authorization: `Bearer ${token}` }),
  };
}

/** The same token for `toolkit artifacts`. */
export function artifactsTokenEnv(token: string): Record<string, string> {
  return token === "" ? {} : { ARTIFACTS_ASSISTANT_TOKEN: token };
}

export type RemoteArtifactBoard = {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly artifactCount: number;
  readonly lastActivityAt: string;
  readonly ownerName: string | null;
  readonly ownerKey: string | null;
  readonly url: string;
};

export type RemoteArtifactItem = {
  readonly id: string;
  readonly boardSlug: string;
  readonly boardTitle: string;
  readonly title: string;
  readonly kind: string;
  readonly ownerKey: string;
  readonly versionCount: number;
  readonly openThreadCount: number;
  readonly createdAt: string;
  readonly url: string;
};

export type RemoteArtifactsSnapshot = {
  readonly available: boolean;
  readonly baseUrl: string;
  readonly boards: readonly RemoteArtifactBoard[];
  readonly items: readonly RemoteArtifactItem[];
};

export type PublishToArtifactsResult = {
  readonly ok: true;
  readonly reviewUrl: string;
  readonly artifactId: string | null;
  readonly boardSlug: string;
};

export type ArtifactsFetchFn = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export type FetchRemoteArtifactsOptions = {
  readonly limit?: number | undefined;
  readonly token?: string | undefined;
  readonly fixtureMode?: boolean | undefined;
  readonly fetchFn?: ArtifactsFetchFn | undefined;
};

export type ArtifactsPublishRunner = (
  cmd: readonly string[],
  options: {
    readonly env?: Record<string, string | undefined>;
    readonly timeoutMs?: number;
  },
) => Promise<CapturedSpawn>;

export type PublishFileToArtifactsOptions = {
  readonly filePath: string;
  readonly title?: string | undefined;
  readonly boardSlug?: string | undefined;
  readonly irisHome?: string | undefined;
  readonly token?: string | undefined;
  readonly fixtureMode?: boolean | undefined;
  readonly runner?: ArtifactsPublishRunner | undefined;
};

const RemoteBoardRowSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  artifactCount: z.number().optional(),
  lastActivityAt: z.string().optional(),
  createdAt: z.string().optional(),
  owner: z
    .object({
      key: z.string().nullable().optional(),
      name: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  ownerName: z.string().nullable().optional(),
  ownerKey: z.string().nullable().optional(),
});

const BoardsListRespSchema = z.object({
  result: z.object({
    data: z.array(RemoteBoardRowSchema),
  }),
});

const RemoteArtifactRowSchema = z.object({
  id: z.string(),
  boardSlug: z.string(),
  boardTitle: z.string().optional(),
  title: z.string(),
  kind: z.string().optional(),
  ownerKey: z.string().optional(),
  versionCount: z.number().optional(),
  openThreadCount: z.number().optional(),
  createdAt: z.string().optional(),
});

const ArtifactsListRespSchema = z.object({
  result: z.object({
    data: z.array(RemoteArtifactRowSchema),
  }),
});

const PublishJsonOutputSchema = z.object({
  url: z.string().optional(),
  reviewUrl: z.string().optional(),
  artifactId: z.string().nullable().optional(),
  id: z.string().nullable().optional(),
  boardSlug: z.string().optional(),
  board: z.union([z.string(), z.object({ slug: z.string() })]).optional(),
  artifacts: z
    .array(
      z.object({
        id: z.string().optional(),
        reviewUrl: z.string().optional(),
        url: z.string().optional(),
      }),
    )
    .optional(),
});

function nonEmptyOr(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : fallback;
}

function unavailableSnapshot(): RemoteArtifactsSnapshot {
  return {
    available: false,
    baseUrl: ARTIFACTS_BASE_URL,
    boards: [],
    items: [],
  };
}

function buildTrpcUrl(procedure: string, input: object): string {
  const encoded = encodeURIComponent(JSON.stringify(input));
  return `${ARTIFACTS_BASE_URL}/trpc/${procedure}?input=${encoded}`;
}

export async function fetchRemoteArtifacts(
  options: FetchRemoteArtifactsOptions = {},
): Promise<RemoteArtifactsSnapshot> {
  if (options.fixtureMode === true) {
    return unavailableSnapshot();
  }
  const limit = options.limit ?? 24;
  const doFetch: ArtifactsFetchFn =
    options.fetchFn ?? ((url, init) => fetch(url, init));
  const init: RequestInit = {
    headers: artifactsHeaders(options.token ?? ""),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  };

  try {
    const [boardsRes, itemsRes] = await Promise.all([
      doFetch(buildTrpcUrl("boards.list", { state: "active", limit }), init),
      doFetch(buildTrpcUrl("artifacts.list", { limit }), init),
    ]);
    if (!boardsRes.ok || !itemsRes.ok) return unavailableSnapshot();

    const [boardsJson, itemsJson] = await Promise.all([
      boardsRes.json(),
      itemsRes.json(),
    ]);
    const parsedBoards = BoardsListRespSchema.safeParse(boardsJson);
    const parsedItems = ArtifactsListRespSchema.safeParse(itemsJson);
    if (!parsedBoards.success || !parsedItems.success) {
      return unavailableSnapshot();
    }

    const boards: RemoteArtifactBoard[] = parsedBoards.data.result.data.map(
      (row) => ({
        id: row.id,
        slug: row.slug,
        title: row.title,
        description: row.description ?? "",
        artifactCount: row.artifactCount ?? 0,
        lastActivityAt: row.lastActivityAt ?? row.createdAt ?? "",
        ownerName: row.owner?.name ?? row.ownerName ?? null,
        ownerKey: row.owner?.key ?? row.ownerKey ?? null,
        url: `${ARTIFACTS_BASE_URL}/b/${row.slug}`,
      }),
    );

    const items: RemoteArtifactItem[] = parsedItems.data.result.data.map(
      (row) => ({
        id: row.id,
        boardSlug: row.boardSlug,
        boardTitle: row.boardTitle ?? row.boardSlug,
        title: row.title,
        kind: row.kind ?? "file",
        ownerKey: row.ownerKey ?? "",
        versionCount: row.versionCount ?? 1,
        openThreadCount: row.openThreadCount ?? 0,
        createdAt: row.createdAt ?? "",
        url: `${ARTIFACTS_BASE_URL}/a/${row.id}`,
      }),
    );

    return {
      available: true,
      baseUrl: ARTIFACTS_BASE_URL,
      boards,
      items,
    };
  } catch {
    return unavailableSnapshot();
  }
}

async function resolveToolkitBinary(irisHome: string): Promise<string> {
  const candidates = [
    path.join(irisHome, "app", "toolkit"),
    path.join(os.homedir(), ".local", "bin", "toolkit"),
  ];
  for (const candidate of candidates) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  return "toolkit";
}

function extractArtifactIdFromUrl(url: string): string | null {
  const match = /\/a\/([\w.-]+)/u.exec(url);
  return match?.[1] ?? null;
}

function extractBoardSlug(
  data: z.infer<typeof PublishJsonOutputSchema>,
  fallbackBoard: string,
): string {
  if (data.boardSlug !== undefined) return data.boardSlug;
  if (typeof data.board === "string") return data.board;
  return data.board?.slug ?? fallbackBoard;
}

function parsePublishJson(
  trimmed: string,
  fallbackBoard: string,
): PublishToArtifactsResult | null {
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const parsed = PublishJsonOutputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;
  const first = data.artifacts?.[0];
  const reviewUrl =
    data.reviewUrl ?? data.url ?? first?.reviewUrl ?? first?.url;
  if (reviewUrl === undefined || reviewUrl === "") return null;
  const artifactId =
    data.artifactId ??
    data.id ??
    first?.id ??
    extractArtifactIdFromUrl(reviewUrl);
  return {
    ok: true,
    reviewUrl,
    artifactId,
    boardSlug: extractBoardSlug(data, fallbackBoard),
  };
}

function parsePublishStdout(
  stdout: string,
  fallbackBoard: string,
): PublishToArtifactsResult | null {
  const trimmed = stdout.trim();
  if (trimmed !== "") {
    const fromJson = parsePublishJson(trimmed, fallbackBoard);
    if (fromJson !== null) return fromJson;
  }
  const urlMatch =
    /https:\/\/artifacts\.tailnet-1a49\.ts\.net\/[^\s"'<>]+/u.exec(stdout);
  if (urlMatch?.[0] === undefined) return null;
  const reviewUrl = urlMatch[0];
  return {
    ok: true,
    reviewUrl,
    artifactId: extractArtifactIdFromUrl(reviewUrl),
    boardSlug: fallbackBoard,
  };
}

export async function publishFileToArtifacts(
  options: PublishFileToArtifactsOptions,
): Promise<PublishToArtifactsResult> {
  const baseName = path.basename(options.filePath);
  const resolvedTitle = nonEmptyOr(
    options.title,
    baseName === "" ? "attachment" : baseName,
  );
  const resolvedBoard = nonEmptyOr(options.boardSlug, DEFAULT_BOARD_SLUG);

  if (options.fixtureMode === true) {
    const artifactId = `fixture-${crypto.randomUUID().slice(0, 8)}`;
    return {
      ok: true,
      reviewUrl: `${ARTIFACTS_BASE_URL}/a/${artifactId}`,
      artifactId,
      boardSlug: resolvedBoard,
    };
  }

  const irisHome = options.irisHome ?? path.join(os.homedir(), ".iris");
  const toolkitBin = await resolveToolkitBinary(irisHome);
  const runner = options.runner ?? spawnAndCapture;
  const cmd = [
    toolkitBin,
    "artifacts",
    "publish",
    options.filePath,
    "--title",
    resolvedTitle,
    "--board",
    resolvedBoard,
    "--json",
  ];

  const env = buildFilteredHostEnvBase({
    ARTIFACTS_URL: ARTIFACTS_BASE_URL,
    ...artifactsTokenEnv(options.token ?? ""),
  });

  const result = await runner(cmd, {
    env,
    timeoutMs: PUBLISH_TIMEOUT_MS,
  });

  if (result.exitCode !== 0) {
    const detail = nonEmptyOr(result.stderr, result.stdout.trim());
    throw new Error(
      `Artifacts publish failed (exit ${String(result.exitCode)})${detail === "" ? "" : `: ${detail}`}`,
    );
  }

  const parsed = parsePublishStdout(result.stdout, resolvedBoard);
  if (parsed === null) {
    throw new Error(
      "Artifacts publish succeeded but did not return a review URL",
    );
  }
  return parsed;
}
