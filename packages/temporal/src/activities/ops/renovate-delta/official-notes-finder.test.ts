import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { describe, expect, test } from "vitest";
import {
  curatedOfficialReleaseProbes,
  discoverOfficialReleaseNotes,
  extractCandidateAnnouncementUrls,
  isNoisyReleaseBody,
} from "./official-notes-finder.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const FIXED_NOW = new Date("2026-12-07T20:00:00.000Z");

function makeCandidate(
  overrides: Partial<ResolvedRenovateCandidate> = {},
): ResolvedRenovateCandidate {
  return {
    packageName: "bun",
    lookupName: "oven-sh/bun",
    targetVersion: "1.3.2",
    runningVersion: null,
    pinnedVersion: "1.3.1",
    effectiveFromVersion: "1.3.1",
    consumers: [],
    ecosystem: "github-releases",
    updateType: "patch",
    cacheKey: "test-key",
    ...overrides,
  };
}

describe("isNoisyReleaseBody", () => {
  test("detects auto-generated GitHub What's Changed PR dumps and bare commit lists", () => {
    const prDump = `## What's Changed
* fix: handle timeout cleanly by @alice in https://github.com/org/repo/pull/101
* feat: add retry header by @bob in https://github.com/org/repo/pull/102
* @carol made their first contribution in https://github.com/org/repo/pull/103

**Full Changelog**: https://github.com/org/repo/compare/v1.0.0...v1.1.0`;

    expect(isNoisyReleaseBody(prDump)).toBe(true);

    const commitList = `- a1b2c3d fix crash on startup
- d4e5f6a chore: bump dependencies
- 7890abc ci: update release workflow`;

    expect(isNoisyReleaseBody(commitList)).toBe(true);
  });

  test("preserves human-authored release summaries even when followed by PR links", () => {
    const richNotes = `This release introduces native WebSocket compression, fixes a race condition in the SQLite prepared statement cache that could corrupt concurrent reads, and reduces cold-start memory usage by roughly 18% across Linux ARM64 workers.

## What's Changed
* perf: shrink startup heap by @dev in https://github.com/org/repo/pull/500`;

    expect(isNoisyReleaseBody(richNotes)).toBe(false);
    expect(
      isNoisyReleaseBody("Fixes CVE-2026-1234 in TLS certificate validation."),
    ).toBe(false);
  });
});

describe("extractCandidateAnnouncementUrls", () => {
  test("extracts official blog/migration links and strictly excludes noisy GitHub/badge/social URLs", () => {
    const body = `Read the full [Bun v1.3.2 release blog post](https://bun.com/blog/bun-v1.3.2) for details!
Also see our [Upgrade Guide](https://bun.com/docs/upgrade/v1-3).
* fix: something by @alice in https://github.com/oven-sh/bun/pull/9999
* Full Changelog: https://github.com/oven-sh/bun/compare/bun-v1.3.1...bun-v1.3.2
![badge](https://img.shields.io/npm/v/bun.svg)
Follow us on https://x.com/bunjavascript or sponsor at https://github.com/sponsors/oven-sh`;

    const extracted = extractCandidateAnnouncementUrls(body, "https://bun.com");
    expect(extracted).toEqual([
      {
        url: "https://bun.com/blog/bun-v1.3.2",
        kind: "announcement",
        label: "Bun v1.3.2 release blog post",
      },
      {
        url: "https://bun.com/docs/upgrade/v1-3",
        kind: "migration",
        label: "Upgrade Guide",
      },
    ]);
  });
});

describe("curatedOfficialReleaseProbes", () => {
  test("generates deterministic official probes for bun, typescript, talos, and kubernetes", () => {
    expect(
      curatedOfficialReleaseProbes(
        makeCandidate({ packageName: "bun", targetVersion: "1.3.0" }),
      ).map((p) => p.url),
    ).toEqual([
      "https://bun.com/blog/bun-v1.3.0",
      "https://bun.com/blog/bun-v1.3",
    ]);

    expect(
      curatedOfficialReleaseProbes(
        makeCandidate({
          packageName: "typescript",
          lookupName: undefined,
          targetVersion: "5.8.2",
        }),
      ).map((p) => p.url),
    ).toEqual([
      "https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-8.html",
    ]);

    expect(
      curatedOfficialReleaseProbes(
        makeCandidate({
          packageName: "ghcr.io/siderolabs/installer",
          lookupName: undefined,
          targetVersion: "v1.11.5",
        }),
      ).map((p) => p.url),
    ).toEqual(["https://www.talos.dev/v1.11/introduction/what-is-new/"]);

    expect(
      curatedOfficialReleaseProbes(
        makeCandidate({
          packageName: "kubernetes/kubernetes",
          lookupName: undefined,
          targetVersion: "1.34.1",
        }),
      ).map((p) => p.url),
    ).toEqual(["https://relnotes.k8s.io/?releaseVersions=1.34.1"]);
  });
});

describe("discoverOfficialReleaseNotes", () => {
  test("verifies Bun blog post via curated probe, checks version mention, and extracts readable excerpt", async () => {
    const html = `<!doctype html><html><body>
      <nav>Site Navigation</nav>
      <article>
        <h1>Bun v1.3.2</h1>
        <p>Bun v1.3.2 fixes 42 bugs across bun test, bundler CSS minification, and Node.js http2 compatibility.</p>
      </article>
      <footer>Copyright</footer>
    </body></html>`;
    const fetched: string[] = [];
    const fakeFetch: Fetch = async (input) => {
      const url = typeof input === "string" ? input : input.href;
      fetched.push(url);
      if (url === "https://bun.com/blog/bun-v1.3.2") {
        return new Response(html, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await discoverOfficialReleaseNotes({
      candidate: makeCandidate(),
      releaseText:
        "## What's Changed\n* fix: bug by @a in https://github.com/oven-sh/bun/pull/1",
      homepageUrl: "https://bun.com",
      fetchImpl: fakeFetch,
      now: FIXED_NOW,
    });

    expect(fetched).toEqual(["https://bun.com/blog/bun-v1.3.2"]);
    expect(result.primaryLink).toEqual({
      kind: "announcement",
      label: "Bun v1.3.2 Release Blog",
      url: "https://bun.com/blog/bun-v1.3.2",
      primary: true,
    });
    expect(result.articleText).toContain("fixes 42 bugs across bun test");
    expect(result.articleText).not.toContain("Site Navigation");
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.outcome).toBe("hit");
  });

  test("rejects HTTP 200 pages that do not mention target version and caps fetches at 4", async () => {
    let calls = 0;
    const fakeFetch: Fetch = async () => {
      calls += 1;
      return new Response(
        "<html><body><p>Welcome to our generic landing page with lots of unrelated marketing copy.</p></body></html>",
        { status: 200, headers: { "content-type": "text/html" } },
      );
    };

    const releaseText = [
      "Read blog post: https://example.org/blog/post-1",
      "Read blog post: https://example.org/blog/post-2",
      "Read blog post: https://example.org/blog/post-3",
      "Read blog post: https://example.org/blog/post-4",
      "Read blog post: https://example.org/blog/post-5",
    ].join("\n");

    const result = await discoverOfficialReleaseNotes({
      candidate: makeCandidate({
        packageName: "example-lib",
        lookupName: undefined,
      }),
      releaseText,
      fetchImpl: fakeFetch,
      now: FIXED_NOW,
    });

    expect(calls).toBe(4);
    expect(result.primaryLink).toBeUndefined();
    expect(result.articleText).toBeUndefined();
    expect(result.attempts.every((a) => a.outcome === "miss")).toBe(true);
  });

  test("keeps a generic migration guide supplemental while verifying a later release post", async () => {
    const migrationUrl =
      "https://react.dev/blog/2024/04/25/react-19-upgrade-guide";
    const releaseUrl = "https://react.dev/blog/2024/12/05/react-19";
    const fetched: string[] = [];
    const fakeFetch: Fetch = async (input) => {
      const url = typeof input === "string" ? input : input.href;
      fetched.push(url);
      const content =
        url === migrationUrl
          ? "Back up your application and run the codemod before upgrading."
          : "React 19.0.0 introduces Actions and simplifies async transitions.";
      return new Response(content, {
        headers: { "content-type": "text/plain" },
      });
    };
    const candidate = makeCandidate({
      packageName: "react",
      lookupName: undefined,
      targetVersion: "19.0.0",
    });
    const migration = `[Migration Guide](${migrationUrl})`;
    const result = await discoverOfficialReleaseNotes({
      candidate,
      releaseText: `${migration}\n[Release blog](${releaseUrl})`,
      homepageUrl: "https://react.dev",
      fetchImpl: fakeFetch,
      now: FIXED_NOW,
    });

    expect(fetched).toEqual([migrationUrl, releaseUrl]);
    expect(result.primaryLink).toMatchObject({
      kind: "announcement",
      primary: true,
      url: releaseUrl,
    });
    expect(result.articleText).toContain("React 19.0.0 introduces Actions");
    expect(result.extraLinks).toEqual([
      { kind: "migration", label: "Migration Guide", url: migrationUrl },
    ]);

    const onlyMigration = await discoverOfficialReleaseNotes({
      candidate,
      releaseText: migration,
      fetchImpl: fakeFetch,
      now: FIXED_NOW,
    });
    expect(onlyMigration.primaryLink).toBeUndefined();
    expect(onlyMigration.articleText).toBeUndefined();
    expect(onlyMigration.extraLinks).toEqual(result.extraLinks);
  });
});
