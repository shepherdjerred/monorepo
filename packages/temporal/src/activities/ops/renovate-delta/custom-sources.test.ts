import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, test } from "vitest";
import { fetchCustomSourceEvidence } from "./custom-sources.ts";
import { filterAndVerifyBestLinks } from "./link-verification.ts";
import {
  curatedOfficialReleaseProbes,
  extractCandidateAnnouncementUrls,
} from "./official-notes-finder.ts";
import { resolveUpstreamRegistryInfo } from "./registry-resolver.ts";
import {
  filterReleasesForComponent,
  matchDiscoveredTag,
} from "./tag-matching.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const FIXED_NOW = new Date("2026-12-13T23:00:00.000Z");

function makeCandidate(
  overrides: Partial<ResolvedRenovateCandidate> = {},
): ResolvedRenovateCandidate {
  return {
    packageName: "the-storm/multiverse-core",
    targetVersion:
      "https://cdn.modrinth.com/data/3wmN97b8/versions/otREunWG/multiverse-core-5.8.3.jar",
    runningVersion: null,
    pinnedVersion:
      "https://cdn.modrinth.com/data/3wmN97b8/versions/de7TbcZG/multiverse-core-5.8.2.jar",
    effectiveFromVersion:
      "https://cdn.modrinth.com/data/3wmN97b8/versions/de7TbcZG/multiverse-core-5.8.2.jar",
    consumers: ["packages/the-storm/server/plugins.json"],
    ecosystem: "custom.modrinth",
    updateType: "patch",
    cacheKey: "test-custom-key",
    ...overrides,
  };
}

const modrinthFakeFetch: Fetch = async (input) => {
  const url = typeof input === "string" ? input : input.toString();
  if (url === "https://api.modrinth.com/v2/project/3wmN97b8/version") {
    return Response.json([
      {
        id: "otREunWG",
        project_id: "3wmN97b8",
        version_number: "5.8.3",
        name: "5.8.3",
        changelog: "## What's Changed\n* Fix enforce access permission typo",
      },
      {
        id: "de7TbcZG",
        project_id: "3wmN97b8",
        version_number: "5.8.2",
        name: "5.8.2",
        changelog: "Previous baseline",
      },
    ]);
  }
  return new Response("not found", { status: 404 });
};

describe("custom-sources Modrinth and XenForo RSS", () => {
  test("fetches Modrinth changelog range from cdn.modrinth.com version URLs", async () => {
    const attempts: RenovateAttempt[] = [];
    const result = await fetchCustomSourceEvidence({
      candidate: makeCandidate(),
      fetchImpl: modrinthFakeFetch,
      checkedAt: FIXED_NOW.toISOString(),
      attempts,
    });

    expect(result).toBeDefined();
    expect(result?.evidence.complete).toBe(true);
    expect(result?.evidence.reason).toBe("notes-found");
    expect(result?.evidence.text).toContain(
      "Fix enforce access permission typo",
    );
    expect(result?.evidence.text).not.toContain("Previous baseline");
    expect(result?.links[0]).toEqual({
      kind: "release",
      label: "Modrinth 5.8.3 release",
      url: "https://modrinth.com/project/3wmN97b8/version/otREunWG",
      primary: true,
    });
  });

  test("matches both XenForo version bumps and security bulletin titles from RSS", async () => {
    const rssXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <item>
      <title>XenForo 2.3.14 and Add-ons Released (Includes Security Fixes)</title>
      <link>https://xenforo.com/community/threads/xenforo-2-3-14.241611/</link>
      <content:encoded><![CDATA[<p>XenForo 2.3.14 fixes XSS and permission bugs.</p>]]></content:encoded>
    </item>
    <item>
      <title>XenForo 2.3.10 &amp; Add-ons and 2.2.19 Released (Includes Security Fix)</title>
      <link>https://xenforo.com/community/threads/xenforo-2-3-10.240000/</link>
      <content:encoded><![CDATA[<p>Patches an authenticated RCE issue in template rendering.</p>]]></content:encoded>
    </item>
  </channel>
</rss>`;

    const fakeFetch: Fetch = async () =>
      new Response(rssXml, {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });

    const versionRes = await fetchCustomSourceEvidence({
      candidate: makeCandidate({
        packageName: "xenforo",
        ecosystem: "custom.xenforo",
        effectiveFromVersion: "2.3.13",
        targetVersion: "2.3.14",
      }),
      fetchImpl: fakeFetch,
      checkedAt: FIXED_NOW.toISOString(),
      attempts: [],
    });
    expect(versionRes?.evidence.evidenceSource).toBe("official-announcement");
    expect(versionRes?.evidence.text).toContain(
      "fixes XSS and permission bugs",
    );
    expect(versionRes?.links[0]?.primary).toBe(true);

    const securityRes = await fetchCustomSourceEvidence({
      candidate: makeCandidate({
        packageName: "xenforo-security",
        ecosystem: "custom.xenforo",
        effectiveFromVersion: "2.3.13",
        targetVersion:
          "XenForo 2.3.10 & Add-ons and 2.2.19 Released (Includes Security Fix)",
      }),
      fetchImpl: fakeFetch,
      checkedAt: FIXED_NOW.toISOString(),
      attempts: [],
    });
    expect(securityRes?.evidence.complete).toBe(true);
    expect(securityRes?.evidence.text).toContain("authenticated RCE issue");
  });
});

describe("live gap regressions: link verification, tag matching, git SHA repos, and nginx", () => {
  test("drops Cloudflare-403 npm links and non-200 fallback links while keeping verified links", async () => {
    const probed: string[] = [];
    const fakeFetch: Fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      probed.push(url);
      if (url === "https://docs.example.com/ok") {
        return new Response("ok", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const links: RenovateLink[] = [
      {
        kind: "announcement",
        label: "Official post",
        url: "https://official.example.com/post",
        primary: true,
      },
      {
        kind: "registry",
        label: "npm",
        url: "https://npmjs.com/package/hash-wasm",
      },
      {
        kind: "docs",
        label: "Working docs",
        url: "https://docs.example.com/ok",
      },
      {
        kind: "docs",
        label: "Broken forum",
        url: "https://forum.example.com/dead",
      },
      { kind: "repo", label: "org/repo", url: "https://github.com/org/repo" },
    ];

    const kept = await filterAndVerifyBestLinks({
      links,
      preverifiedUrls: new Set(["https://official.example.com/post"]),
      fetchImpl: fakeFetch,
      verifyHttp: true,
    });

    expect(kept.map((l) => l.url)).toEqual([
      "https://official.example.com/post",
      "https://docs.example.com/ok",
      "https://github.com/org/repo",
    ]);
    expect(probed).not.toContain("https://official.example.com/post");
    expect(probed).not.toContain("https://github.com/org/repo");
  });

  test("falls back to plain semver or uniform repo tag prefix when component tags do not cover target", () => {
    const itzgReleases = [
      { tagName: "2026.12.0" },
      { tagName: "2026.11.1" },
      { tagName: "minecraft-server-1.8.1" },
    ];
    expect(
      filterReleasesForComponent(
        itzgReleases,
        { packageName: "itzg/minecraft-server" },
        "2026.12.0",
      ).map((r) => r.tagName),
    ).toEqual(["2026.12.0", "2026.11.1"]);

    const codexReleases = [
      { tagName: "rust-v0.177.4" },
      { tagName: "rust-v0.177.3" },
      { tagName: "codex-sdk-0.1.0" },
    ];
    expect(
      filterReleasesForComponent(
        codexReleases,
        { packageName: "@openai/codex-sdk" },
        "0.177.4",
      ).map((r) => r.tagName),
    ).toEqual(["rust-v0.177.4", "rust-v0.177.3"]);
    expect(
      matchDiscoveredTag(
        ["rust-v0.177.4", "rust-v0.177.3", "codex-sdk-0.1.0"],
        "0.177.4",
        { packageName: "@openai/codex-sdk" },
      ),
    ).toBe("rust-v0.177.4");
  });

  test("resolves GitHub repo directly for 40-char git SHA digest updates and adds nginx curated probe", async () => {
    const info = await resolveUpstreamRegistryInfo({
      candidate: makeCandidate({
        packageName: "jorgebucaran/autopair.fish",
        ecosystem: "git-refs",
        effectiveFromVersion: "main",
        targetVersion: "main",
        currentDigest: "4d1752ff5b39819ab58d7337c69220342e9de0e2",
        targetDigest: "b9aaa204cbcacb8f97ab1c07b9773f864947bd85",
      }),
      now: FIXED_NOW,
    });
    expect(info.githubRepo).toEqual({
      owner: "jorgebucaran",
      name: "autopair.fish",
    });

    const nginxProbes = curatedOfficialReleaseProbes(
      makeCandidate({
        packageName: "library/nginx",
        ecosystem: "docker",
        targetVersion: "1.31.11",
      }),
    );
    expect(nginxProbes.map((p) => p.url)).toContain(
      "https://nginx.org/en/CHANGES",
    );

    const extracted = extractCandidateAnnouncementUrls(
      "See the full [release notes](https://www.home-assistant.io/blog/2026/12/01/release-202612/) for details.",
    );
    expect(extracted[0]?.label).toBe("Release notes");
  });
});
