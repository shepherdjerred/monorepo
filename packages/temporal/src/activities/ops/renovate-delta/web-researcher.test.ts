import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type { RenovateLink } from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, test } from "vitest";
import { normalizeSourceUrl } from "./http-safety.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";
import {
  researchCandidateReleaseNotes,
  type WebResearchLlm,
  type WebResearchRawResult,
} from "./web-researcher.ts";

function makeCandidate(
  overrides: Partial<ResolvedRenovateCandidate> = {},
): ResolvedRenovateCandidate {
  return {
    packageName: "acme/widget",
    targetVersion: "2.4.0",
    runningVersion: "2.2.0",
    pinnedVersion: "2.3.0",
    effectiveFromVersion: "2.2.0",
    consumers: ["packages/homelab"],
    ecosystem: "docker",
    updateType: "minor",
    cacheKey: "acme-widget-2.2.0-2.4.0",
    ...overrides,
  };
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function staticLlm(result: WebResearchRawResult): WebResearchLlm {
  return async () => result;
}

const FIXED_NOW = new Date("2026-12-07T20:00:00.000Z");

const non200ThenWorkingFetch: Fetch = async (input) => {
  if (requestUrl(input) === "https://acme.dev/releases/v2.4.0") {
    return new Response("Not found", { status: 404 });
  }
  return new Response("Changelog archive for Acme Widget", {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
};

describe("web-researcher URL normalization and verified hits", () => {
  test("normalizes URLs by stripping utm_* parameters, fragments, and trailing slashes", () => {
    expect(
      normalizeSourceUrl(
        "https://Example.com/blog/v2-4/?utm_source=openai&ref=docs&utm_medium=search#top",
      ),
    ).toBe("example.com/blog/v2-4?ref=docs");
    expect(normalizeSourceUrl("https://example.com/blog/v2-4")).toBe(
      "example.com/blog/v2-4",
    );
    expect(normalizeSourceUrl("ftp://example.com/file")).toBeUndefined();
  });

  test("find-missing returns verified web-research hit with centered excerpt", async () => {
    const paddingBefore = "Older historical release context. ".repeat(150);
    const paddingAfter = "Detailed migration guidance and notes. ".repeat(180);
    const htmlPage = [
      "<!doctype html><html><body>",
      "<nav>Home Docs Blog</nav>",
      `<article><p>${paddingBefore}</p>`,
      "<h2>Release v2.4.0</h2>",
      "<p>Version 2.4.0 introduces zero-downtime secret rotation and reduces memory overhead by 30% for streaming workers.</p>",
      `<p>${paddingAfter}</p></article>`,
      "</body></html>",
    ].join("\n");

    const llm = staticLlm({
      searchedSources: [
        "https://docs.acme.dev/releases/changelog/",
        "https://docs.acme.dev/docs/upgrading",
      ],
      proposal: {
        verdict: "found",
        rationale: "Found the official changelog covering v2.4.0.",
        proposedUrls: [
          "https://docs.acme.dev/releases/changelog?utm_source=openai",
        ],
        bestLinks: [
          {
            kind: "changelog",
            label: "Acme Changelog",
            url: "https://docs.acme.dev/releases/changelog",
          },
          {
            kind: "migration",
            label: "Upgrade Guide",
            url: "https://docs.acme.dev/docs/upgrading",
          },
        ],
      },
    });

    const fetchImpl: Fetch = async (input) => {
      const url = requestUrl(input);
      if (url.startsWith("https://docs.acme.dev/releases/changelog")) {
        return new Response(htmlPage, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url === "https://docs.acme.dev/docs/upgrading") {
        return new Response("Upgrade instructions for Acme Widget", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await researchCandidateReleaseNotes({
      candidate: makeCandidate(),
      mode: "find-missing",
      existingLinks: [],
      priorAttempts: [],
      researchLlm: llm,
      fetchImpl,
      now: FIXED_NOW,
    });

    expect(result.outcome).toBe("found");
    if (result.outcome !== "found") return;
    expect(result.evidenceSource).toBe("web-research");
    expect(result.text).toContain("2.4.0");
    expect(result.text).toContain("zero-downtime secret rotation");
    expect(result.text.length).toBeLessThanOrEqual(6000);
    expect(result.primaryLink).toMatchObject({
      kind: "changelog",
      label: "Acme Changelog",
      primary: true,
    });
    expect(result.bestLinks.map((link) => link.url)).toContain(
      "https://docs.acme.dev/docs/upgrading",
    );
    expect(result.attempts.some((attempt) => attempt.outcome === "hit")).toBe(
      true,
    );
  });

  test("upgrade-noisy returns official-announcement when major.minor blog post is verified", async () => {
    const blogHtml = [
      "<!doctype html><html><body><article>",
      "<h1>Announcing Acme Widget 2.4</h1>",
      "<p>Today we are excited to announce Acme Widget 2.4 with faster cold starts, native OTLP trace batching, and improved Kubernetes readiness probes across all worker deployments.</p>",
      "</article></body></html>",
    ].join("\n");

    const llm = staticLlm({
      searchedSources: ["https://acme.dev/blog/acme-widget-2-4"],
      proposal: {
        verdict: "found",
        rationale: "Official release announcement blog post for Acme 2.4.",
        proposedUrls: ["https://acme.dev/blog/acme-widget-2-4"],
        bestLinks: [
          {
            kind: "announcement",
            label: "Acme Widget 2.4 Blog Post",
            url: "https://acme.dev/blog/acme-widget-2-4",
          },
        ],
      },
    });

    const fetchImpl: Fetch = async () =>
      new Response(blogHtml, {
        status: 200,
        headers: { "content-type": "text/html" },
      });

    const result = await researchCandidateReleaseNotes({
      candidate: makeCandidate({ targetVersion: "2.4.0", updateType: "minor" }),
      mode: "upgrade-noisy",
      existingLinks: [],
      priorAttempts: [],
      researchLlm: llm,
      fetchImpl,
      now: FIXED_NOW,
    });

    expect(result.outcome).toBe("found");
    if (result.outcome !== "found") return;
    expect(result.evidenceSource).toBe("official-announcement");
    expect(result.primaryLink).toEqual({
      kind: "announcement",
      label: "Acme Widget 2.4 Blog Post",
      url: "https://acme.dev/blog/acme-widget-2-4",
      primary: true,
    });
    expect(result.text).toContain("native OTLP trace batching");
  });
});

async function runExpectingNoFetch(llm: WebResearchLlm) {
  let fetchCalls = 0;
  const fetchImpl: Fetch = async () => {
    fetchCalls += 1;
    return new Response("should never execute", { status: 200 });
  };
  const result = await researchCandidateReleaseNotes({
    candidate: makeCandidate(),
    mode: "find-missing",
    existingLinks: [],
    priorAttempts: [],
    researchLlm: llm,
    fetchImpl,
    now: FIXED_NOW,
  });
  expect(fetchCalls).toBe(0);
  expect(result.outcome).toBe("unchanged");
  expect(result.bestLinks).toEqual([]);
  return result;
}

describe("web-researcher grounding, safety, and content guards", () => {
  test("rejects hallucinated URLs not returned by web search without fetching them", async () => {
    const llm = staticLlm({
      searchedSources: ["https://acme.dev/docs/overview"],
      proposal: {
        verdict: "found",
        rationale: "Found release notes.",
        proposedUrls: ["https://acme.dev/blog/hallucinated-v2-4-0"],
        bestLinks: [
          {
            kind: "announcement",
            label: "Hallucinated Post",
            url: "https://acme.dev/blog/hallucinated-v2-4-0",
          },
        ],
      },
    });

    const result = await runExpectingNoFetch(llm);
    expect(
      result.attempts.some(
        (attempt) =>
          attempt.outcome === "error" &&
          attempt.detail ===
            "Rejected ungrounded URL not returned by web search",
      ),
    ).toBe(true);
  });

  test("rejects non-200 proposed URLs and non-200 bestLinks", async () => {
    const llm = staticLlm({
      searchedSources: [
        "https://acme.dev/releases/v2.4.0",
        "https://acme.dev/changelog",
      ],
      proposal: {
        verdict: "found",
        rationale: "Checked release page.",
        proposedUrls: ["https://acme.dev/releases/v2.4.0"],
        bestLinks: [
          {
            kind: "release",
            label: "Broken Release Page",
            url: "https://acme.dev/releases/v2.4.0",
          },
          {
            kind: "changelog",
            label: "Working Changelog",
            url: "https://acme.dev/changelog",
          },
        ],
      },
    });

    const result = await researchCandidateReleaseNotes({
      candidate: makeCandidate(),
      mode: "find-missing",
      existingLinks: [],
      priorAttempts: [],
      researchLlm: llm,
      fetchImpl: non200ThenWorkingFetch,
      now: FIXED_NOW,
    });

    expect(result.outcome).toBe("unchanged");
    expect(result.bestLinks).toEqual([
      {
        kind: "changelog",
        label: "Working Changelog",
        url: "https://acme.dev/changelog",
      },
    ]);
    expect(
      result.attempts.some(
        (attempt) =>
          attempt.outcome === "miss" && attempt.detail.includes("HTTP 404"),
      ),
    ).toBe(true);
  });

  test("rejects SSRF private IP, localhost, and tailnet URLs without calling fetch", async () => {
    const unsafeUrls = [
      "http://127.0.0.1/releases/v2.4.0",
      "https://10.0.0.12/internal-notes",
      "https://secret-service.tailnet.ts.net/changelog",
    ];
    const llm = staticLlm({
      searchedSources: unsafeUrls,
      proposal: {
        verdict: "found",
        rationale: "Suspicious internal links.",
        proposedUrls: unsafeUrls,
        bestLinks: unsafeUrls.map((url, idx) => ({
          kind: "docs" as const,
          label: `Internal ${String(idx)}`,
          url,
        })),
      },
    });

    const result = await runExpectingNoFetch(llm);
    expect(
      result.attempts.filter((attempt) => attempt.outcome === "error").length,
    ).toBeGreaterThanOrEqual(3);
  });

  test("rejects HTTP-200 pages that do not mention the target version", async () => {
    const unrelatedPage =
      "Acme Widget documentation home page. Learn how to install, configure, and operate Acme Widget across Linux, macOS, and Kubernetes clusters. Currently documenting version 1.9.0 and earlier releases.";

    const llm = staticLlm({
      searchedSources: ["https://docs.acme.dev/getting-started"],
      proposal: {
        verdict: "found",
        rationale: "Found docs page.",
        proposedUrls: ["https://docs.acme.dev/getting-started"],
        bestLinks: [],
      },
    });

    const fetchImpl: Fetch = async () =>
      new Response(unrelatedPage, {
        status: 200,
        headers: { "content-type": "text/plain" },
      });

    const result = await researchCandidateReleaseNotes({
      candidate: makeCandidate({ targetVersion: "2.4.3", updateType: "patch" }),
      mode: "find-missing",
      existingLinks: [],
      priorAttempts: [],
      researchLlm: llm,
      fetchImpl,
      now: FIXED_NOW,
    });

    expect(result.outcome).toBe("unchanged");
    expect(
      result.attempts.some(
        (attempt) =>
          attempt.outcome === "miss" &&
          attempt.detail.includes("did not mention target version 2.4.3"),
      ),
    ).toBe(true);
  });
});

describe("web-researcher verified-no-notes and upgrade-noisy fallbacks", () => {
  test("maps no-notes-published in find-missing mode to verified-no-notes with verified HTTP-200 bestLinks", async () => {
    const fetchedUrls: string[] = [];
    const existingLinks: RenovateLink[] = [
      {
        kind: "repo",
        label: "GitHub Repository",
        url: "https://github.com/acme/widget",
      },
    ];

    const llm = staticLlm({
      searchedSources: [
        "https://hub.docker.com/r/acme/widget/tags",
        "https://acme.dev/dead-link",
      ],
      proposal: {
        verdict: "no-notes-published",
        rationale:
          "Upstream publishes rolling container tags without versioned release notes.",
        proposedUrls: [],
        bestLinks: [
          {
            kind: "repo",
            label: "GitHub Repository",
            url: "https://github.com/acme/widget",
          },
          {
            kind: "registry",
            label: "Docker Hub Tags",
            url: "https://hub.docker.com/r/acme/widget/tags",
          },
          {
            kind: "docs",
            label: "Broken Link",
            url: "https://acme.dev/dead-link",
          },
        ],
      },
    });

    const fetchImpl: Fetch = async (input) => {
      const url = requestUrl(input);
      fetchedUrls.push(url);
      if (url === "https://hub.docker.com/r/acme/widget/tags") {
        return new Response("Docker Hub tag listing", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const result = await researchCandidateReleaseNotes({
      candidate: makeCandidate(),
      mode: "find-missing",
      existingLinks,
      priorAttempts: [],
      researchLlm: llm,
      fetchImpl,
      now: FIXED_NOW,
    });

    expect(result.outcome).toBe("verified-no-notes");
    if (result.outcome !== "verified-no-notes") return;
    expect(result.rationale).toContain("without versioned release notes");
    expect(fetchedUrls).not.toContain("https://github.com/acme/widget");
    expect(result.bestLinks.map((link) => link.url)).toEqual([
      "https://github.com/acme/widget",
      "https://hub.docker.com/r/acme/widget/tags",
    ]);
  });

  test("returns unchanged in upgrade-noisy mode when no official announcement post exists", async () => {
    const llm = staticLlm({
      searchedSources: [],
      proposal: {
        verdict: "no-notes-published",
        rationale: "No separate blog announcement exists for 2.4.0.",
        proposedUrls: [],
        bestLinks: [],
      },
    });

    const result = await researchCandidateReleaseNotes({
      candidate: makeCandidate(),
      mode: "upgrade-noisy",
      existingLinks: [],
      priorAttempts: [],
      researchLlm: llm,
      now: FIXED_NOW,
    });

    expect(result.outcome).toBe("unchanged");
    if (result.outcome !== "unchanged") return;
    expect(result.rationale).toContain("No separate blog announcement");
    expect(result.attempts).toMatchObject([
      { source: "web-research", outcome: "miss" },
    ]);
  });

  test.each([
    { searched: false, status: 200 },
    { searched: true, status: 404 },
  ])(
    "keeps a no-notes verdict unverified without a successful searched source ($searched, $status)",
    async ({ searched, status }) => {
      const link = {
        kind: "repo" as const,
        label: "GitHub Repository",
        url: "https://github.com/acme/widget",
      };
      const result = await researchCandidateReleaseNotes({
        candidate: makeCandidate(),
        mode: "find-missing",
        existingLinks: [link],
        priorAttempts: [],
        researchLlm: staticLlm({
          searchedSources: searched ? [link.url] : [],
          proposal: {
            verdict: "no-notes-published",
            rationale: "No releases were published.",
            proposedUrls: [],
            bestLinks: [link],
          },
        }),
        fetchImpl: async () => new Response("Repository", { status }),
        now: FIXED_NOW,
      });
      expect(result).toMatchObject({
        outcome: "unchanged",
        rationale: "No searched source was verified for the no-notes claim.",
      });
    },
  );

  test("strips Docker architecture suffixes when verifying target version and accepts grounded repo and Discourse topic subpaths", async () => {
    const forumTopicUrl = "https://forums.plex.tv/t/plex-media-server/30447";
    const forumPostUrl = "https://forums.plex.tv/t/plex-media-server/30447/723";
    const plexResult = await researchCandidateReleaseNotes({
      candidate: makeCandidate({
        packageName: "plexinc/pms-docker",
        ecosystem: "docker",
        effectiveFromVersion: "1.43.5.11079-b3b13e506-amd64",
        targetVersion: "1.43.6.11212-fa660d0cd-amd64",
      }),
      mode: "find-missing",
      existingLinks: [],
      priorAttempts: [],
      researchLlm: staticLlm({
        searchedSources: [forumTopicUrl],
        proposal: {
          verdict: "found",
          rationale: "Official Plex Media Server release notes thread.",
          proposedUrls: [forumPostUrl],
          bestLinks: [
            { kind: "announcement", label: "Plex Forum", url: forumPostUrl },
          ],
        },
      }),
      fetchImpl: async () =>
        new Response(
          `<html><body><h1>Plex Media Server</h1><p>Plex Media Server 1.43.6.11212-fa660d0cd is now available to everyone with stability fixes and transcoding improvements across Linux containers.</p></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        ),
      now: FIXED_NOW,
    });
    expect(plexResult.outcome).toBe("found");

    const crateResult = await researchCandidateReleaseNotes({
      candidate: makeCandidate({
        packageName: "gpui",
        ecosystem: "cargo",
        effectiveFromVersion: "0.3.12",
        targetVersion: "0.3.16",
      }),
      mode: "find-missing",
      existingLinks: [],
      priorAttempts: [],
      researchLlm: staticLlm({
        searchedSources: ["https://crates.io/crates/gpui-pre"],
        proposal: {
          verdict: "no-notes-published",
          rationale: "No per-crate changelog published for gpui-pre 0.3.16.",
          proposedUrls: [],
          bestLinks: [
            {
              kind: "docs",
              label: "docs.rs gpui-pre 0.3.16",
              url: "https://docs.rs/crate/gpui-pre/0.3.16",
            },
          ],
        },
      }),
      fetchImpl: async () =>
        new Response("gpui-pre 0.3.16 docs", { status: 200 }),
      now: FIXED_NOW,
    });
    expect(crateResult.outcome).toBe("verified-no-notes");
  });
});
