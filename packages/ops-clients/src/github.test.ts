import { describe, expect, test } from "vitest";
import { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import {
  fakeFetch,
  sequence,
} from "@shepherdjerred/ops-clients/test-support/fake-fetch.ts";

function github(...bodies: unknown[]) {
  const fake = sequence(...bodies);
  return {
    ...fake,
    client: new GitHubClient({
      owner: "shepherdjerred",
      name: "monorepo",
      token: () => Promise.resolve("gh-token"),
      fetch: fake.fetch,
    }),
  };
}

function page<T>(nodes: T[], endCursor: string | null) {
  return { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes };
}

const openPr = {
  number: 3067,
  title: "feat: agent identity",
  url: "https://github.com/shepherdjerred/monorepo/pull/3067",
  author: { login: "derrej", __typename: "User" },
  isDraft: false,
  createdAt: "2026-09-20T00:00:00Z",
  updatedAt: "2026-09-24T00:00:00Z",
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  headRefName: "agent-identity",
  baseRefName: "main",
  labels: { nodes: [{ name: "agent" }] },
  commits: {
    nodes: [
      { commit: { oid: "abc", statusCheckRollup: { state: "SUCCESS" } } },
    ],
  },
  reviews: {
    nodes: [
      {
        state: "APPROVED",
        author: { login: "shepherdjerred" },
        commit: { oid: "abc" },
      },
      {
        state: "COMMENTED",
        author: { login: "shepherdjerred" },
        commit: { oid: "abc" },
      },
    ],
  },
};

function merged(
  number: number,
  updatedAt: string,
  mergedAt: string,
  headRefName?: string,
) {
  return {
    number,
    title: `PR ${String(number)}`,
    url: `https://github.com/shepherdjerred/monorepo/pull/${String(number)}`,
    ...(headRefName === undefined ? {} : { headRefName }),
    author: { login: "renovate", __typename: "Bot" },
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt,
    mergedAt,
  };
}

function issue(title: string) {
  return {
    number: 481,
    title,
    url: "https://github.com/shepherdjerred/monorepo/issues/481",
    body: "body",
  };
}

describe("GitHubClient pull requests and history", () => {
  test("pages open pull requests, flattens checks, and checks exact-head approval", async () => {
    const { client, requests } = github(
      { data: { repository: { pullRequests: page([openPr], "c1") } } },
      {
        data: {
          repository: {
            pullRequests: page(
              [
                {
                  ...openPr,
                  number: 1,
                  author: null,
                  baseRefName: "release",
                  commits: {
                    nodes: [
                      { commit: { oid: "new-head", statusCheckRollup: null } },
                    ],
                  },
                  reviews: {
                    nodes: [
                      {
                        state: "APPROVED",
                        author: { login: "shepherdjerred" },
                        commit: { oid: "old-head" },
                      },
                    ],
                  },
                },
                {
                  ...openPr,
                  number: 2,
                  commits: { nodes: [] },
                  reviews: { nodes: [] },
                },
              ],
              null,
            ),
          },
        },
      },
    );
    const prs = await client.openPullRequests();
    expect(prs[0]).toMatchObject({
      number: 3067,
      author: { login: "derrej", kind: "user" },
      checks: "SUCCESS",
      labels: ["agent"],
      draft: false,
      baseRefName: "main",
      headOid: "abc",
      exactHeadApproved: true,
    });
    expect(prs[1]).toMatchObject({
      author: undefined,
      checks: "NONE",
      baseRefName: "release",
      headOid: "new-head",
      exactHeadApproved: false,
    });
    expect(prs[2]).toMatchObject({
      headOid: undefined,
      exactHeadApproved: false,
    });
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer gh-token");
    expect(requests[1]?.body).toMatchObject({
      variables: { owner: "shepherdjerred", name: "monorepo", after: "c1" },
    });
  });

  test("subsequent CHANGES_REQUESTED clears exactHeadApproved", async () => {
    const { client } = github({
      data: {
        repository: {
          pullRequests: page(
            [
              {
                ...openPr,
                reviews: {
                  nodes: [
                    {
                      state: "APPROVED",
                      author: { login: "shepherdjerred" },
                      commit: { oid: "abc" },
                    },
                    {
                      state: "CHANGES_REQUESTED",
                      author: { login: "shepherdjerred" },
                      commit: { oid: "abc" },
                    },
                  ],
                },
              },
            ],
            null,
          ),
        },
      },
    });
    const prs = await client.openPullRequests();
    expect(prs[0]?.exactHeadApproved).toBe(false);
  });

  test("stops merged pagination at the first PR updated before the window and maps branch", async () => {
    const since = new Date("2026-09-17T00:00:00Z");
    const { client, requests } = github({
      data: {
        repository: {
          pullRequests: page(
            [
              merged(
                10,
                "2026-09-24T00:00:00Z",
                "2026-09-23T00:00:00Z",
                "renovate/react-19.x",
              ),
              merged(9, "2026-09-20T00:00:00Z", "2026-09-10T00:00:00Z"),
              merged(8, "2026-09-16T00:00:00Z", "2026-09-16T00:00:00Z"),
            ],
            "more",
          ),
        },
      },
    });
    const prs = await client.mergedPullRequests(since);
    expect(prs.map((pr) => pr.number)).toEqual([10]);
    expect(prs[0]?.author).toEqual({ login: "renovate", kind: "bot" });
    expect(prs[0]?.branch).toBe("renovate/react-19.x");
    expect(requests).toHaveLength(1);
  });

  test("reads past 2,000 merges with one token, including the window boundary", async () => {
    const cutoff = "2026-09-17T00:00:00Z";
    const older = "2026-09-16T23:59:59Z";
    const fake = fakeFetch((_request, index) => {
      const nodes =
        index === 20
          ? [merged(2, cutoff, cutoff), merged(1, older, older)]
          : Array.from({ length: 100 }, (_, row) =>
              merged(2002 - index * 100 - row, cutoff, cutoff),
            );
      const pullRequests = page(nodes, String(index + 1));
      return Response.json({ data: { repository: { pullRequests } } });
    });
    let tokens = 0;
    const client = new GitHubClient({
      owner: "shepherdjerred",
      name: "monorepo",
      token: () => Promise.resolve(String(++tokens)),
      fetch: fake.fetch,
    });
    const results = await client.mergedPullRequests(new Date(cutoff));
    expect(results).toHaveLength(2001);
    expect(results.at(-1)?.number).toBe(2);
    expect(tokens).toBe(1);
    expect(fake.requests).toHaveLength(21);
    expect(fake.requests.at(-1)?.body).toMatchObject({
      variables: { after: "20" },
    });
  });

  test("rejects a stuck merge cursor instead of returning duplicate history", async () => {
    const stuck = { data: { repository: { pullRequests: page([], "c1") } } };
    const { client } = github(stuck, stuck);
    await expect(client.mergedPullRequests(new Date(0))).rejects.toThrow(
      "cursor did not advance",
    );
  });

  test("fails incomplete history and keeps the smaller open PR limit", async () => {
    const pages = Array.from({ length: 50 }, (_, index) => ({
      data: { repository: { pullRequests: page([], String(index)) } },
    }));
    await expect(
      github(...pages).client.mergedPullRequests(new Date(0)),
    ).rejects.toThrow("GitHub merged pull requests exceeded 50 pages");
    await expect(github(...pages).client.openPullRequests()).rejects.toThrow(
      "GitHub open pull requests exceeded 20 pages",
    );
  });

  test("a GraphQL errors array fails even with partial data", async () => {
    const { client } = github({
      data: null,
      errors: [{ message: "Resource not accessible by integration" }],
    });
    await expect(client.openPullRequests()).rejects.toThrow(
      "github: GraphQL error (1): Resource not accessible by integration",
    );
  });
});

describe("GitHubClient history and issues", () => {
  test("reads path history, branch head, and open issue by title", async () => {
    const commit = {
      oid: "d34db33f",
      messageHeadline: "chore: bump image pins",
      committedDate: "2026-09-24T09:00:00Z",
      url: "https://github.com/shepherdjerred/monorepo/commit/d34db33f",
    };
    const { client, requests } = github(
      {
        data: {
          repository: {
            ref: { target: { history: page([commit], null) } },
          },
        },
      },
      {
        data: {
          repository: {
            ref: {
              target: { ...commit, statusCheckRollup: { state: "FAILURE" } },
            },
          },
        },
      },
      {
        data: {
          search: {
            nodes: [
              issue("Dependency Dashboard"),
              issue("Not the Dependency Dashboard"),
            ],
          },
        },
      },
    );
    await expect(
      client.commitsTouching({
        branch: "main",
        path: "packages/version-catalog/src/catalog.json",
        since: new Date("2026-09-23T00:00:00Z"),
      }),
    ).resolves.toEqual([
      {
        oid: "d34db33f",
        headline: "chore: bump image pins",
        committedAt: "2026-09-24T09:00:00Z",
        url: commit.url,
      },
    ]);
    expect(requests[0]?.body).toMatchObject({
      variables: {
        ref: "refs/heads/main",
        since: "2026-09-23T00:00:00.000Z",
      },
    });
    await expect(client.branchHead("main")).resolves.toMatchObject({
      oid: "d34db33f",
      checks: "FAILURE",
    });
    await expect(
      client.openIssueByTitle("Dependency Dashboard"),
    ).resolves.toMatchObject({ number: 481, body: "body" });

    const missing = github({ data: { search: { nodes: [] } } });
    await expect(
      missing.client.openIssueByTitle("Dependency Dashboard"),
    ).rejects.toThrow(/found 0/u);
  });
});

describe("GitHubClient rate limits and release deltas", () => {
  test("fetches GraphQL and REST core rate limits", async () => {
    const { client, requests } = github(
      {
        data: {
          rateLimit: {
            limit: 5000,
            cost: 1,
            remaining: 4800,
            used: 200,
            resetAt: "2026-09-24T13:00:00Z",
          },
        },
      },
      {
        resources: {
          core: {
            limit: 5000,
            remaining: 4950,
            used: 50,
            reset: 1_790_254_800,
          },
        },
      },
    );
    const limits = await client.rateLimits();
    expect(limits).toEqual({
      graphql: {
        limit: 5000,
        remaining: 4800,
        used: 200,
        resetAt: "2026-09-24T13:00:00Z",
        cost: 1,
      },
      core: {
        limit: 5000,
        remaining: 4950,
        used: 50,
        resetAt: new Date(1_790_254_800 * 1000).toISOString(),
      },
    });
    expect(requests[1]?.url).toBe("https://api.github.com/rate_limit");
  });

  test("reports release pagination coverage from Link headers even with a full final page", async () => {
    const release = {
      tag_name: "v2.0.0",
      name: null,
      body: null,
      html_url: "https://github.com/acme/foo/releases/tag/v2.0.0",
      draft: false,
      prerelease: false,
      published_at: null,
      created_at: "2026-09-20T00:00:00Z",
    };
    const fullPage = Array.from({ length: 20 }, () => release);
    const lookup = (maxPages: number) => {
      const fake = fakeFetch((_request, index) =>
        index === 0
          ? Response.json([release], {
              headers: { link: '<next-page>; rel="next"' },
            })
          : Response.json(fullPage),
      );
      const result = new GitHubClient({
        owner: "acme",
        name: "foo",
        token: () => Promise.resolve("test"),
        fetch: fake.fetch,
      }).releasesBetweenWithCoverage({
        owner: "acme",
        name: "foo",
        maxPages,
        pageSize: 20,
      });
      return { result, requests: fake.requests };
    };
    const limited = await lookup(1).result;
    expect(limited.complete).toBe(false);
    expect(limited.releases).toHaveLength(1);
    const { result, requests } = lookup(2);
    const all = await result;
    expect(all.complete).toBe(true);
    expect(all.releases).toHaveLength(21);
    expect(requests.map(({ url }) => new URL(url).search)).toEqual([
      "?per_page=20&page=1",
      "?per_page=20&page=2",
    ]);
  });

  test("fetches pull request body, release notes, and commit comparisons", async () => {
    const { client, requests } = github(
      {
        data: {
          repository: {
            pullRequest: {
              number: 42,
              title: "chore(deps): bump foo",
              body: "Release notes...",
              headRefName: "renovate/foo-2.x",
              url: "https://github.com/shepherdjerred/monorepo/pull/42",
            },
          },
        },
      },
      [
        {
          tag_name: "v2.0.0",
          name: "2.0.0",
          body: "Breaking changes",
          html_url: "https://github.com/acme/foo/releases/tag/v2.0.0",
          draft: false,
          prerelease: false,
          published_at: "2026-09-20T00:00:00Z",
          created_at: "2026-09-20T00:00:00Z",
        },
        {
          tag_name: "v2.1.0-draft",
          name: null,
          body: null,
          html_url: "https://github.com/acme/foo/releases/tag/v2.1.0-draft",
          draft: true,
          prerelease: false,
          published_at: null,
          created_at: "2026-09-21T00:00:00Z",
        },
      ],
      {
        ahead_by: 2,
        html_url: "https://github.com/acme/foo/compare/v1.0.0...v2.0.0",
        commits: [
          {
            sha: "111",
            commit: {
              message: "feat!: v2\n\nDetails",
              committer: { date: "2026-09-19T12:00:00Z" },
            },
          },
        ],
      },
    );

    await expect(client.pullRequestBody(42)).resolves.toEqual({
      number: 42,
      title: "chore(deps): bump foo",
      body: "Release notes...",
      headRefName: "renovate/foo-2.x",
      url: "https://github.com/shepherdjerred/monorepo/pull/42",
    });

    await expect(
      client.releasesBetween({ owner: "acme", name: "foo", maxPages: 2 }),
    ).resolves.toEqual([
      {
        tagName: "v2.0.0",
        name: "2.0.0",
        body: "Breaking changes",
        url: "https://github.com/acme/foo/releases/tag/v2.0.0",
        prerelease: false,
        publishedAt: "2026-09-20T00:00:00Z",
      },
    ]);
    expect(requests[1]?.url).toBe(
      "https://api.github.com/repos/acme/foo/releases?per_page=100&page=1",
    );

    await expect(
      client.compareCommits({
        owner: "acme",
        name: "foo",
        base: "v1.0.0",
        head: "v2.0.0",
      }),
    ).resolves.toEqual({
      aheadBy: 2,
      htmlUrl: "https://github.com/acme/foo/compare/v1.0.0...v2.0.0",
      commits: [
        {
          sha: "111",
          headline: "feat!: v2",
          committedAt: "2026-09-19T12:00:00Z",
        },
      ],
    });
    expect(requests[2]?.url).toBe(
      "https://api.github.com/repos/acme/foo/compare/v1.0.0...v2.0.0",
    );
  });
});

function sampleRelease(overrides?: Record<string, unknown>) {
  return {
    tag_name: "v2.0.0",
    name: "Release 2.0.0",
    body: "Release notes",
    html_url: "https://github.com/acme/foo/releases/tag/v2.0.0",
    draft: false,
    prerelease: false,
    published_at: "2026-09-20T00:00:00Z",
    created_at: "2026-09-20T00:00:00Z",
    ...overrides,
  };
}

function makeClient(fetchImpl: Fetch) {
  return new GitHubClient({
    owner: "shepherdjerred",
    name: "monorepo",
    token: () => Promise.resolve("gh-token"),
    fetch: fetchImpl,
    retryDelayMs: 0,
  });
}

describe("GitHubClient transient retries and page salvage", () => {
  test("retries transient 502 once and succeeds on second attempt", async () => {
    const fake = fakeFetch((_request, index) =>
      index === 0
        ? new Response("Bad Gateway", { status: 502 })
        : Response.json(sampleRelease()),
    );
    const client = makeClient(fake.fetch);
    const release = await client.releaseByTag({
      owner: "acme",
      name: "foo",
      tag: "v2.0.0",
    });
    expect(release?.tagName).toBe("v2.0.0");
    expect(fake.requests).toHaveLength(2);
  });

  test("retries transient network error once and succeeds", async () => {
    let attempts = 0;
    const client = makeClient(() => {
      attempts += 1;
      if (attempts === 1) {
        return Promise.reject(new TypeError("network reset"));
      }
      return Promise.resolve(Response.json(sampleRelease()));
    });
    const release = await client.releaseByTag({
      owner: "acme",
      name: "foo",
      tag: "v2.0.0",
    });
    expect(release?.tagName).toBe("v2.0.0");
    expect(attempts).toBe(2);
  });

  test("does not retry 404, 403, or schema mismatch", async () => {
    const notFound = fakeFetch(
      () => new Response("Not Found", { status: 404 }),
    );
    await expect(
      makeClient(notFound.fetch).releaseByTag({
        owner: "acme",
        name: "foo",
        tag: "v9.9.9",
      }),
    ).resolves.toBeUndefined();
    expect(notFound.requests).toHaveLength(1);

    const forbidden = fakeFetch(
      () => new Response("Forbidden", { status: 403 }),
    );
    await expect(
      makeClient(forbidden.fetch).releaseByTag({
        owner: "acme",
        name: "foo",
        tag: "v2.0.0",
      }),
    ).rejects.toThrow("github: HTTP 403");
    expect(forbidden.requests).toHaveLength(1);

    const badSchema = fakeFetch(() => Response.json({ unexpected: true }));
    await expect(
      makeClient(badSchema.fetch).releaseByTag({
        owner: "acme",
        name: "foo",
        tag: "v2.0.0",
      }),
    ).rejects.toThrow(/response did not match schema/u);
    expect(badSchema.requests).toHaveLength(1);
  });

  test("salvages page 1 releases when page 2 fails 503 twice", async () => {
    const fake = fakeFetch((_request, index) => {
      if (index === 0) {
        return Response.json([sampleRelease({ tag_name: "v2.0.0" })], {
          headers: { link: '<next-page>; rel="next"' },
        });
      }
      return new Response("Service Unavailable", { status: 503 });
    });
    const history = await makeClient(fake.fetch).releasesBetweenWithCoverage({
      owner: "acme",
      name: "foo",
      maxPages: 3,
      pageSize: 20,
    });
    expect(history.complete).toBe(false);
    expect(history.failedAtPage).toBe(2);
    expect(history.errorMessage).toContain("HTTP 503");
    expect(history.releases.map((entry) => entry.tagName)).toEqual(["v2.0.0"]);
    // Page 1 (1 request) + Page 2 initial + 1 retry = 3 requests
    expect(fake.requests).toHaveLength(3);
  });

  test("rejects when page 1 of releasesBetweenWithCoverage fails after retry", async () => {
    const fake = fakeFetch(
      () => new Response("Service Unavailable", { status: 503 }),
    );
    await expect(
      makeClient(fake.fetch).releasesBetweenWithCoverage({
        owner: "acme",
        name: "foo",
        maxPages: 3,
      }),
    ).rejects.toThrow("github: HTTP 503");
    expect(fake.requests).toHaveLength(2);
  });
});

describe("GitHubClient releaseByTag, matchingTags, rawRepoFile, and repoInfo", () => {
  test("releaseByTag returns release on hit, ignores draft, and returns undefined on 404", async () => {
    const fake = fakeFetch((_request, index) => {
      if (index === 0) {
        return Response.json(
          sampleRelease({ tag_name: "@scope/pkg@1.2.3", name: "1.2.3" }),
        );
      }
      if (index === 1) {
        return Response.json(sampleRelease({ draft: true }));
      }
      return new Response("Not Found", { status: 404 });
    });
    const client = makeClient(fake.fetch);

    await expect(
      client.releaseByTag({
        owner: "acme",
        name: "foo",
        tag: "@scope/pkg@1.2.3",
      }),
    ).resolves.toMatchObject({
      tagName: "@scope/pkg@1.2.3",
      name: "1.2.3",
    });
    expect(fake.requests[0]?.url).toBe(
      "https://api.github.com/repos/acme/foo/releases/tags/%40scope%2Fpkg%401.2.3",
    );

    await expect(
      client.releaseByTag({ owner: "acme", name: "foo", tag: "v2.0.0-draft" }),
    ).resolves.toBeUndefined();

    await expect(
      client.releaseByTag({ owner: "acme", name: "foo", tag: "missing" }),
    ).resolves.toBeUndefined();
  });

  test("matchingTags strips refs/tags/, respects prefix and maxTags, and returns [] on 404", async () => {
    const fake = fakeFetch((_request, index) => {
      if (index === 0) {
        return Response.json([
          { ref: "refs/tags/v1.0.0", object: { sha: "aaa", type: "tag" } },
          { ref: "refs/tags/v1.1.0", object: { sha: "bbb", type: "commit" } },
          { ref: "refs/tags/v1.2.0", object: { sha: "ccc", type: "commit" } },
        ]);
      }
      return new Response("Not Found", { status: 404 });
    });
    const client = makeClient(fake.fetch);

    await expect(
      client.matchingTags({
        owner: "acme",
        name: "foo",
        prefix: "v1.",
        maxTags: 2,
      }),
    ).resolves.toEqual(["v1.0.0", "v1.1.0"]);
    expect(fake.requests[0]?.url).toBe(
      "https://api.github.com/repos/acme/foo/git/matching-refs/tags/v1.",
    );

    await expect(
      client.matchingTags({ owner: "acme", name: "foo" }),
    ).resolves.toEqual([]);
    expect(fake.requests[1]?.url).toBe(
      "https://api.github.com/repos/acme/foo/git/matching-refs/tags",
    );
  });

  test("rawRepoFile returns text, encodes path segments, retries transient errors, and handles 404/oversized", async () => {
    const fake = fakeFetch((_request, index) => {
      if (index === 0) {
        return new Response("Bad Gateway", { status: 502 });
      }
      if (index === 1) {
        return new Response("# Changelog\n- v2.0.0\n", { status: 200 });
      }
      if (index === 2) {
        return new Response("Not Found", { status: 404 });
      }
      if (index === 3) {
        return new Response("x".repeat(64), { status: 200 });
      }
      return new Response("small", {
        status: 200,
        headers: { "content-length": "999999" },
      });
    });
    const client = makeClient(fake.fetch);

    await expect(
      client.rawRepoFile({
        owner: "acme",
        name: "foo",
        path: "docs/my changelog/CHANGELOG.md",
        ref: "v2.0.0",
      }),
    ).resolves.toBe("# Changelog\n- v2.0.0\n");
    expect(fake.requests[0]?.url).toBe(
      "https://api.github.com/repos/acme/foo/contents/docs/my%20changelog/CHANGELOG.md?ref=v2.0.0",
    );
    expect(fake.requests[0]?.headers.get("accept")).toBe(
      "application/vnd.github.raw+json",
    );
    expect(fake.requests[0]?.headers.get("authorization")).toBe(
      "Bearer gh-token",
    );

    await expect(
      client.rawRepoFile({
        owner: "acme",
        name: "foo",
        path: "MISSING.md",
      }),
    ).resolves.toBeUndefined();

    await expect(
      client.rawRepoFile({
        owner: "acme",
        name: "foo",
        path: "CHANGELOG.md",
        maxBytes: 32,
      }),
    ).resolves.toBeUndefined();

    await expect(
      client.rawRepoFile({
        owner: "acme",
        name: "foo",
        path: "HUGE.md",
        maxBytes: 32,
      }),
    ).resolves.toBeUndefined();
  });

  test("rawRepoFile cancels a chunked response once it exceeds the byte limit", async () => {
    let pulls = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(new Uint8Array(3));
          if (pulls === 3) controller.close();
        },
        cancel() {
          canceled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const fake = fakeFetch(() => new Response(stream));
    const client = makeClient(fake.fetch);

    await expect(
      client.rawRepoFile({
        owner: "acme",
        name: "foo",
        path: "CHANGELOG.md",
        maxBytes: 5,
      }),
    ).resolves.toBeUndefined();
    expect(pulls).toBe(2);
    expect(canceled).toBe(true);
  });

  test("repoInfo parses canonical renamed full_name and returns undefined on 404", async () => {
    const fake = fakeFetch((_request, index) => {
      if (index === 0) {
        return Response.json({
          full_name: "k2-fsa/sherpa-onnx",
          default_branch: "master",
          html_url: "https://github.com/k2-fsa/sherpa-onnx",
          homepage: "https://k2-fsa.github.io/sherpa/onnx/",
        });
      }
      return new Response("Not Found", { status: 404 });
    });
    const client = makeClient(fake.fetch);

    await expect(
      client.repoInfo({ owner: "csukuangfj", name: "sherpa-onnx" }),
    ).resolves.toEqual({
      owner: "k2-fsa",
      name: "sherpa-onnx",
      defaultBranch: "master",
      htmlUrl: "https://github.com/k2-fsa/sherpa-onnx",
      homepage: "https://k2-fsa.github.io/sherpa/onnx/",
    });
    expect(fake.requests[0]?.url).toBe(
      "https://api.github.com/repos/csukuangfj/sherpa-onnx",
    );

    await expect(
      client.repoInfo({ owner: "acme", name: "deleted-repo" }),
    ).resolves.toBeUndefined();
  });
});
