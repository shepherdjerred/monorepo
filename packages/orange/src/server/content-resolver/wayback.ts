import type { StoryMirrorLink } from "@shepherdjerred/orange/shared/categories.ts";
import { extractArticleFromHtml } from "./article-extractor.ts";
import { parseJsonSafe } from "./domain-resolvers.ts";
import { WaybackAvailableSchema } from "./domain-schemas.ts";
import type { SsrfSafeFetchFn as SafeFetchFn } from "@shepherdjerred/errors-config/ssrf";

export type WaybackResolution = {
  readonly mirror: StoryMirrorLink;
  readonly extractedTitle: string | null;
  readonly excerpt: string;
};

function normalizeSnapshotUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.hostname === "web.archive.org" && parsed.protocol === "http:") {
      parsed.protocol = "https:";
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export async function resolveWaybackSnapshot(
  rawUrl: string,
  safeFetch: SafeFetchFn,
  fetchSnapshot = false,
): Promise<WaybackResolution | null> {
  const res = await safeFetch(
    `https://archive.org/wayback/available?url=${encodeURIComponent(rawUrl)}`,
  );
  if (!res.ok) return null;
  const parsed = WaybackAvailableSchema.safeParse(parseJsonSafe(res.body));
  if (!parsed.success) return null;

  const closest = parsed.data.archived_snapshots?.closest;
  if (closest?.available !== true || closest.url === undefined) return null;
  const snapshotUrl = normalizeSnapshotUrl(closest.url);
  if (snapshotUrl === null) return null;

  const mirror: StoryMirrorLink = {
    kind: "wayback",
    label: "wayback",
    url: snapshotUrl,
    sourceCommentId: null,
  };
  if (!fetchSnapshot) return { mirror, extractedTitle: null, excerpt: "" };

  // The id_ form is the page as captured, without Wayback's own toolbar.
  const snapshotRes = await safeFetch(
    snapshotUrl.replace(/\/web\/(\d+)\//u, "/web/$1id_/"),
  );
  if (!snapshotRes.ok || snapshotRes.body.length === 0) {
    return { mirror, extractedTitle: null, excerpt: "" };
  }
  const extracted = extractArticleFromHtml(snapshotRes.body, snapshotUrl);
  return { mirror, extractedTitle: extracted.title, excerpt: extracted.text };
}
