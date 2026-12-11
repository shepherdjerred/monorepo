import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { describe, expect, test, vi } from "vitest";
import {
  extractChangelogWindow,
  fetchChangelogFileEvidence,
  parseGithubBlobUrl,
} from "./changelog-file-fetcher.ts";
import { fetchCandidateChangelogEvidence } from "./changelog-fetcher.ts";
import { fetchPublicHttpsText } from "./http-safety.ts";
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

const ROUTER_REPO = "https://github.com/remix-run/react-router";
const ROUTER_VERSIONS = ["8.5.0", "8.5.1", "8.5.2", "8.5.3"];
const routerCandidate = makeCandidate({
  packageName: "react-router",
  sourceUrl: ROUTER_REPO,
  targetVersion: "8.5.3",
  pinnedVersion: "8.4.0",
  effectiveFromVersion: "8.4.0",
});

function routerRelease(version: string, body: string) {
  const tagName = `react-router@${version}`;
  return {
    tagName,
    name: tagName,
    body,
    url: `${ROUTER_REPO}/releases/tag/${tagName}`,
    prerelease: false,
    publishedAt: FIXED_NOW.toISOString(),
  };
}

function routerAnchor(version: string) {
  return `#v${version.replaceAll(".", "")}`;
}

describe("linked GitHub release notes", () => {
  test("summarizes all four tagged React Router changelog sections with exact citations", async () => {
    const rawRepoFile = vi.fn(async ({ ref }: { ref?: string }) => {
      const version = ref?.split("@").at(-1);
      if (version === undefined) throw new Error("Expected an exact tag");
      return [
        "```md",
        `## v${version}`,
        "Fenced example rather than release notes.",
        "```",
        `## v${version}`,
        "### Fixes",
        `- Version ${version} fixed navigation.`,
        "Additional upstream release notes. ".repeat(300),
        "## v8.4.0",
        "Baseline details outside the requested range.",
      ].join("\n");
    });
    const compareCommits = vi.fn(async () => {
      throw new Error("All release notes were resolved");
    });
    const evidence = await fetchCandidateChangelogEvidence({
      candidate: routerCandidate,
      github: {
        releasesBetweenWithCoverage: async () => ({
          releases: ROUTER_VERSIONS.map((version) =>
            routerRelease(
              version,
              `[Changelog](${ROUTER_REPO}/blob/main/CHANGELOG.md${routerAnchor(version)})`,
            ),
          ),
          complete: true,
        }),
        rawRepoFile,
        compareCommits,
      },
      fetchImpl: async () => new Response(null, { status: 404 }),
      enableOfficialNotesDiscovery: false,
      now: FIXED_NOW,
    });
    expect(evidence).toMatchObject({
      complete: true,
      evidenceSource: "github-releases",
      intermediateReleaseCount: 4,
      reason: "truncated",
    });
    expect(compareCommits).not.toHaveBeenCalled();
    expect(rawRepoFile).toHaveBeenCalledTimes(4);
    for (const version of ROUTER_VERSIONS) {
      const url = `${ROUTER_REPO}/blob/refs/tags/react-router%40${version}/CHANGELOG.md${routerAnchor(version)}`;
      expect(evidence.text).toContain(`Version ${version} fixed navigation.`);
      expect(evidence.releaseUrls).toContain(url);
      expect(evidence.bestLinks).toContainEqual({
        kind: "changelog",
        label: `react-router@${version} changelog`,
        url,
      });
      expect(rawRepoFile).toHaveBeenCalledWith({
        owner: "remix-run",
        name: "react-router",
        ref: `refs/tags/react-router@${version}`,
        path: "CHANGELOG.md",
        maxBytes: 512 * 1024,
      });
    }
    expect(evidence.text).not.toMatch(/Fenced example|Baseline details/u);
    expect(evidence.text.length).toBeLessThanOrEqual(24_000);
  });

  test("uses the exact comparison when pointers have no matching same-repo section", async () => {
    const compareUrl = `${ROUTER_REPO}/compare/react-router@8.4.0...react-router@8.5.3`;
    const compareCommits = vi.fn(async () => ({
      htmlUrl: compareUrl,
      aheadBy: 1,
      commits: [
        {
          sha: "a".repeat(40),
          headline: "Fix navigation fallback",
          committedAt: FIXED_NOW.toISOString(),
        },
      ],
    }));
    const rawRepoFile = vi.fn(async ({ ref }: { ref?: string }) =>
      ref === "refs/tags/react-router@8.5.3"
        ? "## v8.5.2\nOld patch details"
        : undefined,
    );
    const evidence = await fetchCandidateChangelogEvidence({
      candidate: routerCandidate,
      github: {
        releasesBetweenWithCoverage: async () => ({
          releases: [
            routerRelease("8.5.1", "Fix narrow browser edge case"),
            routerRelease(
              "8.5.2",
              "https://github.com/other/repo/blob/main/CHANGELOG.md#v852",
            ),
            routerRelease(
              "8.5.3",
              `${ROUTER_REPO}/blob/refs/heads/main/CHANGELOG.md#v853`,
            ),
          ],
          complete: true,
        }),
        matchingTags: async () => ["react-router@8.4.0", "react-router@8.5.3"],
        compareCommits,
        rawRepoFile,
      },
      fetchImpl: async () => new Response(null, { status: 404 }),
      enableOfficialNotesDiscovery: false,
      now: FIXED_NOW,
    });
    expect(evidence).toMatchObject({
      compareUrl,
      complete: true,
      evidenceSource: "github-tags",
    });
    expect(evidence.text).toContain("Fix navigation fallback");
    expect(evidence.text).toContain("Fix narrow browser edge case");
    expect(evidence.text).not.toMatch(/Old patch details|other\/repo/u);
    expect(rawRepoFile.mock.calls.flat()).not.toContainEqual(
      expect.objectContaining({ ref: "refs/tags/react-router@8.5.2" }),
    );
    expect(compareCommits).toHaveBeenCalledWith({
      owner: "remix-run",
      name: "react-router",
      base: "react-router@8.4.0",
      head: "react-router@8.5.3",
    });
  });
});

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

  test.each([
    "https://github.com/encode/httpx/blob/%E0/CHANGELOG.md",
    "https://raw.githubusercontent.com/encode/httpx/%E0/CHANGELOG.md",
    "https://raw.githubusercontent.com/encode/httpx/refs/tags/%E0/CHANGELOG.md",
  ])("treats a malformed encoded ref in %s as unusable", (target) => {
    expect(parseGithubBlobUrl(target)).toBeUndefined();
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

  test("keeps complete version coverage when every version has an excerpt", () => {
    const result = extractChangelogWindow({
      markdown: `## 1.3.0\nTarget details. ${"Extra target notes. ".repeat(80)}\n## 1.2.0\nIntermediate details. ${"Extra intermediate notes. ".repeat(80)}\n## 1.1.0\nBaseline.`,
      effectiveFromVersion: "1.1.0",
      targetVersion: "1.3.0",
      maxChars: 800,
    });

    expect(result).toMatchObject({
      matchedVersions: ["1.3.0", "1.2.0"],
      complete: true,
      truncated: true,
    });
    expect(result?.text).toContain("Target details.");
    expect(result?.text).toContain("Intermediate details.");
    expect(result?.text.length).toBeLessThanOrEqual(800);
  });

  test("does not count a heading whose body does not fit in the budget", () => {
    const result = extractChangelogWindow({
      markdown: `## 1.3.0\nTarget details.\n## 1.2.0 ${"Long heading. ".repeat(80)}\nIntermediate details.\n## 1.1.0\nBaseline.`,
      effectiveFromVersion: "1.1.0",
      targetVersion: "1.3.0",
      maxChars: 800,
    });

    expect(result).toMatchObject({
      matchedVersions: ["1.3.0"],
      complete: false,
      truncated: true,
    });
    expect(result?.text).toContain("Target details.");
  });

  test("keeps notes from populated sections and marks empty versions incomplete", () => {
    const result = extractChangelogWindow({
      markdown: "## 1.3.0\nTarget details.\n## 1.2.0\n\n## 1.1.0\nBaseline.",
      effectiveFromVersion: "1.1.0",
      targetVersion: "1.3.0",
    });

    expect(result).toMatchObject({
      matchedVersions: ["1.3.0"],
      complete: false,
      truncated: false,
    });
    expect(result?.text).toContain("Target details.");
  });
});

describe("public changelog fetches", () => {
  test.each(["fe80", "fe90", "fea0", "febf"])(
    "rejects link-local IPv6 block %s before sending a request",
    async (prefix) => {
      const fetchImpl = vi.fn(sampleMarkdownFetch);
      const result = await fetchPublicHttpsText({
        url: `https://[${prefix}::1]/CHANGELOG.md`,
        fetchImpl,
      });
      expect(result.ok).toBe(false);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );
});

describe("fetchChangelogFileEvidence", () => {
  test("reports evidence-budget excerpts for a single oversized release", async () => {
    const changelogUrl = "https://example.org/docs/changelog.md";
    const evidence = await fetchCandidateChangelogEvidence({
      candidate: makeCandidate({
        packageName: "library",
        ecosystem: "git-refs",
        effectiveFromVersion: "1.2.0",
        changelogUrl,
      }),
      github: {
        releasesBetweenWithCoverage: async () => ({
          releases: [],
          complete: true,
        }),
        compareCommits: async () => {
          throw new Error("No GitHub repo");
        },
      },
      fetchImpl: async () =>
        new Response(
          `## 1.3.0\nTarget details. ${"More upstream change notes. ".repeat(900)}\n## 1.2.0\nBaseline.`,
          { headers: { "content-type": "text/markdown" } },
        ),
      enableOfficialNotesDiscovery: false,
      now: FIXED_NOW,
    });
    expect(evidence).toMatchObject({
      evidenceSource: "changelog-file",
      complete: true,
      reason: "truncated",
    });
    expect(evidence.text).toContain("Target details.");
    expect(evidence.text).toMatch(/…$/u);
    expect(evidence.text.length).toBeLessThanOrEqual(24_000);
  });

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
