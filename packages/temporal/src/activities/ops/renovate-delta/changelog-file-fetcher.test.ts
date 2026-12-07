import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { describe, expect, test } from "vitest";
import {
  extractChangelogWindow,
  fetchChangelogFileEvidence,
  parseGithubBlobUrl,
} from "./changelog-file-fetcher.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const FIXED_NOW = new Date("2026-12-07T20:00:00.000Z");

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]
- Pending work

## [1.3.0] - 2026-11-10
### Added
- Native HTTP/3 client support.

\`\`\`md
## 9.9.9
Not a real heading inside code fence
\`\`\`

## [1.2.0] - 2026-10-15
### Fixed
- Fixed connection pool leak under high load.

## [1.1.0] - 2026-09-01
- Baseline release notes.
`;

const sampleMarkdownFetch: Fetch = async () =>
  new Response(SAMPLE_CHANGELOG, {
    status: 200,
    headers: { "content-type": "text/markdown" },
  });

function makeCandidate(
  overrides: Partial<ResolvedRenovateCandidate> = {},
): ResolvedRenovateCandidate {
  return {
    packageName: "@tanstack/react-router",
    targetVersion: "1.3.0",
    runningVersion: null,
    pinnedVersion: "1.1.0",
    effectiveFromVersion: "1.1.0",
    consumers: [],
    ecosystem: "npm",
    updateType: "minor",
    cacheKey: "test-key",
    ...overrides,
  };
}

describe("parseGithubBlobUrl", () => {
  test("parses github.com blob and raw.githubusercontent.com URLs", () => {
    expect(
      parseGithubBlobUrl(
        "https://github.com/TanStack/router/blob/main/packages/react-router/CHANGELOG.md",
      ),
    ).toEqual({
      owner: "TanStack",
      name: "router",
      ref: "main",
      path: "packages/react-router/CHANGELOG.md",
    });

    expect(
      parseGithubBlobUrl(
        "https://raw.githubusercontent.com/encode/httpx/refs/heads/master/CHANGELOG.md",
      ),
    ).toEqual({
      owner: "encode",
      name: "httpx",
      ref: "master",
      path: "CHANGELOG.md",
    });

    expect(
      parseGithubBlobUrl("https://github.com/encode/httpx/issues/1"),
    ).toBeUndefined();
    expect(
      parseGithubBlobUrl(
        "http://github.com/encode/httpx/blob/main/CHANGELOG.md",
      ),
    ).toBeUndefined();
  });
});

describe("extractChangelogWindow", () => {
  test("slices (effectiveFromVersion, targetVersion] newest-first and ignores fenced headings", () => {
    const result = extractChangelogWindow({
      markdown: SAMPLE_CHANGELOG,
      effectiveFromVersion: "1.1.0",
      targetVersion: "1.3.0",
    });

    expect(result).toBeDefined();
    expect(result?.matchedVersions).toEqual(["1.3.0", "1.2.0"]);
    expect(result?.complete).toBe(true);
    expect(result?.truncated).toBe(false);
    expect(result?.text).toContain("Native HTTP/3 client support");
    expect(result?.text).toContain("Fixed connection pool leak");
    expect(result?.text).not.toContain("Baseline release notes");
    expect(result?.text).not.toContain("Pending work");
  });

  test("guarantees target version is preserved when truncating to maxChars", () => {
    const result = extractChangelogWindow({
      markdown: SAMPLE_CHANGELOG,
      effectiveFromVersion: "1.1.0",
      targetVersion: "1.3.0",
      maxChars: 170,
    });

    expect(result).toBeDefined();
    expect(result?.matchedVersions).toEqual(["1.3.0"]);
    expect(result?.truncated).toBe(true);
    expect(result?.complete).toBe(false);
    expect(result?.text).toContain("## [1.3.0]");
    expect(result?.text).toContain("Native HTTP/3 client support");
  });
});

describe("fetchChangelogFileEvidence", () => {
  test("tries changelogUrl via github.rawRepoFile first when it is a GitHub blob URL", async () => {
    const probed: string[] = [];
    const result = await fetchChangelogFileEvidence({
      candidate: makeCandidate(),
      changelogUrl:
        "https://github.com/TanStack/router/blob/main/packages/react-router/CHANGELOG.md",
      githubRepo: { owner: "TanStack", name: "router" },
      repoDirectory: "packages/react-router",
      github: {
        rawRepoFile: async ({ path }) => {
          probed.push(path);
          return SAMPLE_CHANGELOG;
        },
      },
      now: FIXED_NOW,
    });

    expect(probed).toEqual(["packages/react-router/CHANGELOG.md"]);
    expect(result?.matchedVersions).toEqual(["1.3.0", "1.2.0"]);
    expect(result?.label).toBe("packages/react-router/CHANGELOG.md");
    expect(result?.attempts[0]?.outcome).toBe("hit");
  });

  test("falls back from repoDirectory/CHANGELOG.md to CHANGELOG.md, CHANGES.md, HISTORY.md and stops on first hit", async () => {
    const probed: string[] = [];
    const result = await fetchChangelogFileEvidence({
      candidate: makeCandidate(),
      githubRepo: { owner: "TanStack", name: "router" },
      repoDirectory: "packages/react-router",
      defaultBranch: "main",
      github: {
        rawRepoFile: async ({ path }) => {
          probed.push(path);
          return path === "CHANGES.md" ? SAMPLE_CHANGELOG : undefined;
        },
      },
      now: FIXED_NOW,
    });

    expect(probed).toEqual([
      "packages/react-router/CHANGELOG.md",
      "CHANGELOG.md",
      "CHANGELOG.rst",
      "CHANGES.md",
    ]);
    expect(result?.label).toBe("CHANGES.md");
    expect(result?.url).toBe(
      "https://github.com/TanStack/router/blob/main/CHANGES.md",
    );
    expect(result?.attempts.map((a) => a.outcome)).toEqual([
      "miss",
      "miss",
      "miss",
      "hit",
    ]);
  });

  test("fetches non-GitHub changelogUrl via public HTTPS", async () => {
    const result = await fetchChangelogFileEvidence({
      candidate: makeCandidate(),
      changelogUrl: "https://example.org/docs/changelog.md",
      fetchImpl: sampleMarkdownFetch,
      now: FIXED_NOW,
    });

    expect(result?.url).toBe("https://example.org/docs/changelog.md");
    expect(result?.matchedVersions).toEqual(["1.3.0", "1.2.0"]);
  });
});
