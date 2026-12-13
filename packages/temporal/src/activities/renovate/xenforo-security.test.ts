import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { hasManualOnlyTarget } from "./manual-only.ts";
import {
  parseXenforoSecurityFeed,
  readXenforoSecurity,
  retainXenforoSecurityNotices,
  XENFORO_SECURITY_UNAVAILABLE,
} from "./xenforo-security.ts";

const feed = `<rss><channel>
  <item><title>Security updates for XenForo (2.2, 2.3)</title><link>https://xenforo.com/community/threads/security.10/</link><pubDate>Sat, 28 Nov 2026 11:33:33 +0000</pubDate></item>
  <item><title>XenForo 2.3.13 Released (Includes Security Fixes)</title><link>https://xenforo.com/community/threads/release.9/</link><pubDate>Fri, 02 Oct 2026 09:46:01 +0000</pubDate></item>
  <item><title>Cumulative security update for XenForo</title><link>https://xenforo.com/community/threads/old.8/</link><pubDate>Tue, 01 Sep 2026 09:00:00 +0000</pubDate></item>
  <item><title>XenForo 2.4.0 Beta 1 Released</title><link>https://xenforo.com/community/threads/beta.7/</link><pubDate>Mon, 30 Nov 2026 09:00:00 +0000</pubDate></item>
</channel></rss>`;

async function withRepo<T>(
  review: unknown,
  run: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), "xenforo-security-"));
  try {
    const policyDir = path.join(directory, "packages/ops-model/src");
    await mkdir(policyDir, { recursive: true });
    await Bun.write(
      path.join(policyDir, "forum-bundle-policy.json"),
      JSON.stringify({ xenforoVersion: "2.3.13" }),
    );
    await Bun.write(
      path.join(policyDir, "xenforo-security-review.json"),
      JSON.stringify(review),
    );
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a same-version security bulletin creates a real manual-only reminder", async () => {
  await withRepo({ reviewedThrough: null }, async (directory) => {
    const { candidates } = await readXenforoSecurity(directory, {
      fetchImpl: async () => new Response(feed),
    });
    expect(candidates).toHaveLength(3);
    const item = candidates?.[0];
    expect(item).toMatchObject({
      urgency: "high",
      targets: [
        {
          currentVersion: "2.3.13",
          targetVersion: null,
          targetValue: "Security updates for XenForo (2.2, 2.3)",
        },
      ],
      evidenceUrls: ["https://xenforo.com/community/threads/security.10/"],
    });
    expect(item && hasManualOnlyTarget(item)).toBe(true);
    expect(
      item &&
        hasManualOnlyTarget({
          targets: item.targets.map((target) => ({
            ...target,
            filePath: "other.json",
          })),
        }),
    ).toBe(true);
  });
});

test("the reviewed-through marker acknowledges notices without inventing a version", async () => {
  await withRepo(
    { reviewedThrough: "2026-11-28T11:33:33Z" },
    async (directory) => {
      const result = await readXenforoSecurity(directory, {
        fetchImpl: async () => new Response(feed),
      });
      expect(result.candidates).toEqual([]);
    },
  );
  await withRepo({ reviewedThrough: "not-a-date" }, async (directory) => {
    await expect(
      readXenforoSecurity(directory, {
        fetchImpl: async () => new Response(feed),
      }),
    ).rejects.toThrow();
  });
});

test("security notices before and after an installed release require acknowledgment", () => {
  expect(
    parseXenforoSecurityFeed(feed, null).map((item) => item.url),
  ).toContain("https://xenforo.com/community/threads/old.8/");
  expect(parseXenforoSecurityFeed(feed, "2026-09-01T09:00:00Z")).toHaveLength(
    2,
  );
  expect(() => parseXenforoSecurityFeed("<rss>", null)).toThrow();
  expect(() =>
    parseXenforoSecurityFeed(
      feed.replace(
        "https://xenforo.com/community/threads/security.10/",
        "https://example.com/",
      ),
      null,
    ),
  ).toThrow();
});

test("feed failures are visible and retain same-source notices without repeated stale text", async () => {
  await withRepo({ reviewedThrough: null }, async (directory) => {
    const { candidates } = await readXenforoSecurity(directory, {
      fetchImpl: async () => new Response(feed),
    });
    const unavailable = await readXenforoSecurity(directory, {
      fetchImpl: async () => new Response("unavailable", { status: 503 }),
    });
    expect(unavailable.candidates).toBeNull();
    const previous = {
      baseSha: "a".repeat(40),
      scannedAt: "2026-12-01T00:00:00.000Z",
      coverage: "complete",
      warnings: [],
      candidates: candidates ?? [],
    } satisfies RenovateRankingSnapshot;
    const failed = {
      ...previous,
      coverage: "partial",
      warnings: [XENFORO_SECURITY_UNAVAILABLE],
      candidates: [],
    } satisfies RenovateRankingSnapshot;
    const retained = retainXenforoSecurityNotices(failed, previous, null);
    expect(retained.candidates).toHaveLength(3);
    expect(retained.candidates[0]?.rationale).toContain(
      "latest feed check failed",
    );
    expect(retainXenforoSecurityNotices(failed, retained, null)).toEqual(
      retained,
    );
    expect(
      retainXenforoSecurityNotices(
        { ...failed, baseSha: "b".repeat(40) },
        previous,
        null,
      ).candidates,
    ).toHaveLength(3);
    expect(
      retainXenforoSecurityNotices(failed, previous, "2026-11-28T11:33:33Z")
        .candidates,
    ).toEqual([]);
    const successful = {
      ...previous,
      baseSha: "b".repeat(40),
      candidates: (candidates ?? []).slice(0, 1),
    };
    const carried = retainXenforoSecurityNotices(successful, retained, null);
    expect(carried.candidates).toHaveLength(3);
    expect(
      new Set(carried.candidates.map((item) => item.targets[0]?.sourceUrl))
        .size,
    ).toBe(3);
    expect(
      carried.candidates.every(
        (item) => !item.rationale.includes("latest feed check failed"),
      ),
    ).toBe(true);
    expect(
      retainXenforoSecurityNotices(
        { ...successful, candidates: [] },
        previous,
        "2026-11-28T11:33:33Z",
      ).candidates,
    ).toHaveLength(0);
  });
});
