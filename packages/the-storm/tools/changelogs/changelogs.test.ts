import { describe, expect, it } from "vitest";
import { analyzeAuditCommits } from "./audit.ts";
import { checkCatalog, checkRelease, type FetchLike } from "./check.ts";
import {
  renderDiscordUpdate,
  renderForumAnnouncement,
  renderRedditRecentUpdates,
} from "./render.ts";
import {
  latestFreshReleaseForReddit,
  loadUpdatesCatalog,
  parseUpdatesJson,
  releasesSinceDate,
  type UpdatesCatalog,
} from "./schema.ts";

const okFetch: FetchLike = async (url) => ({
  ok: true,
  status: 200,
  headers: new Headers({
    "content-type": url.endsWith(".webp") ? "image/webp" : "text/html",
  }),
});

const badMediaFetch: FetchLike = async () => ({
  ok: true,
  status: 200,
  headers: new Headers({
    "content-type": "text/html",
  }),
});

/** The shipped catalog as it was when the release of 29 December was the latest. */
async function catalogOfDecember29(): Promise<UpdatesCatalog> {
  const catalog = await loadUpdatesCatalog();
  const index = catalog.releases.findIndex(
    (release) => release.meta.id === "2026-12-29",
  );
  return { ...catalog, releases: catalog.releases.slice(index) };
}

describe("the-storm changelogs", () => {
  it("loads and validates the shipped updates.yml against all offline gates", async () => {
    const catalog = await loadUpdatesCatalog();
    expect(catalog.releases.length).toBeGreaterThanOrEqual(3);
    const issues = await checkCatalog(catalog, { checkUrls: false });
    expect(issues).toEqual([]);
  });

  it("rejects releases missing media without an explicit mediaWaiver", async () => {
    const catalog = await catalogOfDecember29();
    const broken = structuredClone(catalog);
    const first = broken.releases[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    first.content.media = [];
    first.content.mediaWaiver = "";
    expect(() => parseUpdatesJson(JSON.stringify(broken))).toThrow(
      /mediaWaiver/,
    );
  });

  it("renders Discord, Forum BBCode with media embeds, and Reddit snippets", async () => {
    const catalog = await catalogOfDecember29();
    const latest = catalog.releases[0];
    expect(latest).toBeDefined();
    if (latest === undefined) return;

    const discord = renderDiscordUpdate(latest);
    expect(discord).toContain("hello");
    expect(discord).toContain("Simple Voice Chat");
    expect(discord.length).toBeLessThanOrEqual(2000);

    const forum = renderForumAnnouncement(latest);
    expect(forum.key).toBe("changelog-2026-12-29");
    expect(forum.node).toBe("news");
    expect(forum.message).toContain(
      "[IMG]https://docs.ts-mc.net/screenshots/spawn-town.webp[/IMG]",
    );
    expect(forum.message).toContain("[B]/plot list[/B]");

    const reddit = renderRedditRecentUpdates(latest);
    expect(reddit).toContain("**Recent updates (Dec 29):**");
    expect(reddit).toContain("Simple Voice Chat");
  });

  it("enforces freshness window for Reddit repost updates", async () => {
    const catalog = await catalogOfDecember29();
    expect(latestFreshReleaseForReddit(catalog, "2026-12-30")?.meta.id).toBe(
      "2026-12-29",
    );
    expect(latestFreshReleaseForReddit(catalog, "2027-01-19")?.meta.id).toBe(
      "2026-12-29",
    );
    expect(latestFreshReleaseForReddit(catalog, "2027-01-20")).toBeUndefined();
    expect(
      releasesSinceDate(catalog, "2026-12-24").map((r) => r.meta.id),
    ).toEqual(["2026-12-29", "2026-12-24"]);
  });

  it("verifies media HTTP 200 and Content-Type when checkUrls is enabled", async () => {
    const catalog = await catalogOfDecember29();
    const latest = catalog.releases[0];
    expect(latest).toBeDefined();
    if (latest === undefined) return;

    expect(
      await checkRelease(latest, { checkUrls: true, fetchFn: okFetch }),
    ).toEqual([]);

    const issues = await checkRelease(latest, {
      checkUrls: true,
      fetchFn: badMediaFetch,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.gate).toBe("media");
  });

  it("flags docs, tips, mail, cross-system, and media signals in weekly audit", () => {
    const report = analyzeAuditCommits("2026-12-24", [
      {
        sha: "abc1234",
        date: "2026-12-28T00:00:00Z",
        subject: "feat(the-storm): add voice chat and economy tweak",
        files: [
          "packages/the-storm/plugin/modules/voice/src/main/java/VoiceModule.java",
          "packages/the-storm/plugin/modules/economy/src/main/resources/db/migration/V99__test.sql",
          "packages/homelab/src/cdk8s/src/resources/argo-applications/games/minecraft-tsmc.ts",
        ],
      },
    ]);
    expect(report.changedPluginModules).toEqual(["economy", "voice"]);
    expect(report.mailSignals).toHaveLength(1);
    expect(report.crossSystemSignals).toHaveLength(1);
    expect(report.systemEffectSignals).toHaveLength(1);
    expect(report.warnings.length).toBeGreaterThanOrEqual(3);
  });
});
