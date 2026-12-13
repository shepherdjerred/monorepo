import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { z } from "zod";
import {
  compareRankedRenovateUpdates,
  type RankedRenovateUpdate,
  type RenovateRankingSnapshot,
  type RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { candidateId } from "./ranking-report.ts";

const FEED = "https://xenforo.com/community/forums/announcements/index.rss";
const POLICY = "packages/ops-model/src/forum-bundle-policy.json";
const REVIEW = "packages/ops-model/src/xenforo-security-review.json";
const MAX_FEED_BYTES = 2 * 1024 * 1024;
export const XENFORO_SECURITY_UNAVAILABLE =
  "XenForo security announcements could not be checked; review the official announcements feed.";
const Item = z.object({
  title: z.string().min(1),
  link: z.url(),
  pubDate: z.string().min(1),
});
const Feed = z.object({
  rss: z.object({
    channel: z.object({
      item: z
        .union([Item, z.array(Item).min(1)])
        .transform((items) => (Array.isArray(items) ? items : [items])),
    }),
  }),
});
const Policy = z.object({
  xenforoVersion: z.string().regex(/^\d+\.\d+\.\d+$/u),
});
const Review = z
  .object({ reviewedThrough: z.iso.datetime().nullable() })
  .strict();

type Bulletin = { title: string; url: string; publishedAt: string };

function bulletin(item: z.infer<typeof Item>): Bulletin {
  const link = new URL(item.link);
  if (
    link.protocol !== "https:" ||
    link.hostname !== "xenforo.com" ||
    !link.pathname.startsWith("/community/threads/") ||
    link.search !== "" ||
    link.hash !== ""
  )
    throw new Error("Unexpected XenForo announcement URL");
  const timestamp = Date.parse(item.pubDate);
  if (!Number.isFinite(timestamp))
    throw new TypeError("Invalid announcement date");
  return {
    title: item.title,
    url: link.href,
    publishedAt: new Date(timestamp).toISOString(),
  };
}

export function parseXenforoSecurityFeed(
  xml: string,
  reviewedThrough: string | null,
): Bulletin[] {
  if (/<!DOCTYPE/iu.test(xml))
    throw new Error("Invalid XenForo announcement feed");
  SyntaxValidator.validate(xml);
  const parsed: unknown = new XMLParser({ parseTagValue: false }).parse(xml);
  const items = Feed.parse(parsed).rss.channel.item.map(bulletin);
  const matched = items.filter(
    (item) =>
      /\bxenforo\b/iu.test(item.title) &&
      /\b(?:security|vulnerabilit(?:y|ies))\b/iu.test(item.title) &&
      (reviewedThrough === null ||
        Date.parse(item.publishedAt) > Date.parse(reviewedThrough)),
  );
  return [...new Map(matched.map((item) => [item.url, item])).values()];
}

function candidate(
  item: Bulletin,
  installedVersion: string,
): RankedRenovateUpdate {
  const target: RenovateTarget = {
    manager: "xenforo-security-bulletin",
    datasource: "custom.xenforo-security",
    packageName: "xenforo-security",
    filePath: POLICY,
    currentValue: installedVersion,
    targetValue: item.title,
    currentVersion: installedVersion,
    targetVersion: null,
    currentDigest: null,
    digest: null,
    sourceUrl: item.url,
  };
  return {
    id: candidateId(`xenforo-security/${item.url}`, [target]),
    name: "XenForo security announcement",
    ecosystem: "manual security review",
    targets: [target],
    urgency: "high",
    effort: "unknown",
    needed: true,
    rationale: `Published ${item.publishedAt}. Review the official bulletin and apply any licensed patch manually.`,
    evidenceUrls: [item.url],
    bake: {
      state: "ready",
      eligibleAt: null,
      reason: "Security bulletin requires manual review.",
    },
    blockers: [
      "Manual review and licensed artifact update required; never dispatch automatically.",
    ],
  };
}

type FeedFetch = (url: string, init: RequestInit) => Promise<Response>;

async function readFeed(
  fetchImpl: FeedFetch,
  signal?: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetchImpl(FEED, {
    redirect: "error",
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Feed unavailable");
  }
  if (response.body === null) throw new Error("Feed unavailable");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  for (
    let result = await reader.read();
    !result.done;
    result = await reader.read()
  ) {
    const chunk = z.instanceof(Uint8Array).parse(result.value);
    bytes += chunk.byteLength;
    if (bytes > MAX_FEED_BYTES) {
      await reader.cancel();
      throw new Error("Feed exceeds limit");
    }
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks),
  );
}

export async function readXenforoSecurity(
  repoDir: string,
  options: { fetchImpl?: FeedFetch; signal?: AbortSignal } = {},
): Promise<{
  candidates: RankedRenovateUpdate[] | null;
  reviewedThrough: string | null;
}> {
  const { xenforoVersion } = Policy.parse(
    await Bun.file(path.join(repoDir, POLICY)).json(),
  );
  const { reviewedThrough } = Review.parse(
    await Bun.file(path.join(repoDir, REVIEW)).json(),
  );
  try {
    const feed = await readFeed(options.fetchImpl ?? fetch, options.signal);
    return {
      candidates: parseXenforoSecurityFeed(feed, reviewedThrough).map((item) =>
        candidate(item, xenforoVersion),
      ),
      reviewedThrough,
    };
  } catch {
    options.signal?.throwIfAborted();
    return { candidates: null, reviewedThrough };
  }
}

/** Retain observed notices until the current acknowledgment covers them. */
export function retainXenforoSecurityNotices(
  current: RenovateRankingSnapshot,
  previous: RenovateRankingSnapshot | undefined,
  reviewedThrough: string | null,
): RenovateRankingSnapshot {
  if (previous === undefined) return current;
  const existing = new Set(
    current.candidates.flatMap((item) =>
      item.targets
        .filter((target) => target.datasource === "custom.xenforo-security")
        .map((target) => target.sourceUrl),
    ),
  );
  const retained = previous.candidates.filter(
    (item) =>
      item.targets.some(
        (target) =>
          target.datasource === "custom.xenforo-security" &&
          !existing.has(target.sourceUrl),
      ) &&
      (reviewedThrough === null ||
        (() => {
          const date = /^Published (\S+)\. Review/u.exec(item.rationale)?.[1];
          return (
            date === undefined || Date.parse(date) > Date.parse(reviewedThrough)
          );
        })()),
  );
  const stale = "The latest feed check failed; recheck this announcement.";
  const failed = current.warnings.includes(XENFORO_SECURITY_UNAVAILABLE);
  return {
    ...current,
    candidates: [
      ...current.candidates,
      ...retained.map((item) => ({
        ...item,
        rationale: failed
          ? item.rationale.endsWith(stale)
            ? item.rationale
            : `${item.rationale} ${stale}`
          : item.rationale.endsWith(` ${stale}`)
            ? item.rationale.slice(0, -stale.length - 1)
            : item.rationale,
      })),
    ].sort(compareRankedRenovateUpdates),
  };
}
