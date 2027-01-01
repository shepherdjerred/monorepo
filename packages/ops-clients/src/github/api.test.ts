import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  GITHUB_API_URL,
  GITHUB_API_VERSION,
  GITHUB_GRAPHQL_URL,
  githubApiHeaders,
  githubApiUrl,
  githubGraphql,
  githubRawRepoFile,
  githubRepoBasePath,
  githubRestFetch,
  githubRestJson,
  githubRestPaginate,
  parseGitHubNextLink,
} from "@shepherdjerred/ops-clients/github/api.ts";
import { UpstreamError, type Fetch } from "@shepherdjerred/ops-clients/http.ts";

describe("githubApiHeaders", () => {
  test("includes canonical Accept, Authorization, and API version headers", () => {
    expect(githubApiHeaders("ghp_secret")).toEqual({
      Accept: "application/vnd.github+json",
      Authorization: "Bearer ghp_secret",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    });
  });

  test("omits Authorization when token is undefined and merges optional headers", () => {
    expect(
      githubApiHeaders(undefined, {
        accept: "application/vnd.github.raw+json",
        contentType: "application/json",
        userAgent: "test-agent/1.0",
        headers: { "X-Custom": "1" },
      }),
    ).toEqual({
      Accept: "application/vnd.github.raw+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "Content-Type": "application/json",
      "User-Agent": "test-agent/1.0",
      "X-Custom": "1",
    });
  });
});

describe("githubApiUrl and githubRepoBasePath", () => {
  test("normalizes baseUrl and relative paths, and preserves absolute URLs", () => {
    expect(githubApiUrl("/repos/a/b")).toBe(`${GITHUB_API_URL}/repos/a/b`);
    expect(githubApiUrl("repos/a/b", "https://ghe.example.com///")).toBe(
      "https://ghe.example.com/repos/a/b",
    );
    expect(githubApiUrl("https://api.github.com/rate_limit")).toBe(
      "https://api.github.com/rate_limit",
    );
  });

  test("encodes owner and repo segments", () => {
    expect(githubRepoBasePath("my org", "my/repo")).toBe(
      "/repos/my%20org/my%2Frepo",
    );
  });
});

describe("parseGitHubNextLink", () => {
  test("extracts rel=next URL from multi-link header", () => {
    const header =
      '<https://api.github.com/items?page=1>; rel="prev", ' +
      '<https://api.github.com/items?page=3>; rel="next", ' +
      '<https://api.github.com/items?page=9>; rel="last"';
    expect(parseGitHubNextLink(header)).toBe(
      "https://api.github.com/items?page=3",
    );
  });

  test("returns undefined when absent or null", () => {
    expect(parseGitHubNextLink(null)).toBeUndefined();
    expect(parseGitHubNextLink("")).toBeUndefined();
    expect(
      parseGitHubNextLink('<https://api.github.com/items?page=1>; rel="prev"'),
    ).toBeUndefined();
  });
});

describe("githubRestFetch and githubRestJson", () => {
  test("sends JSON body, canonical headers, and AbortSignal", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fakeFetch: Fetch = (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return Promise.resolve(
        Response.json({ id: 42 }, { headers: { "x-test": "yes" } }),
      );
    };

    let observedHeader: string | null = null;
    const data = await githubRestJson(
      {
        path: "/repos/owner/repo/issues",
        method: "POST",
        token: "tok_123",
        body: { title: "hello" },
        userAgent: "ops-test",
        fetch: fakeFetch,
        onResponse: (res) => {
          observedHeader = res.headers.get("x-test");
        },
      },
      z.object({ id: z.number() }),
    );

    expect(data).toEqual({ id: 42 });
    expect(observedHeader).toBe("yes");
    expect(seenUrl).toBe(`${GITHUB_API_URL}/repos/owner/repo/issues`);
    expect(seenInit?.method).toBe("POST");
    expect(seenInit?.body).toBe(JSON.stringify({ title: "hello" }));
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal);
    expect(seenInit?.headers).toEqual({
      Accept: "application/vnd.github+json",
      Authorization: "Bearer tok_123",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "Content-Type": "application/json",
      "User-Agent": "ops-test",
    });
  });

  test("throws UpstreamError on non-2xx and schema mismatch", async () => {
    await expect(
      githubRestJson(
        {
          path: "/rate_limit",
          token: "t",
          fetch: () => Promise.resolve(new Response("nope", { status: 403 })),
        },
        z.object({ ok: z.boolean() }),
      ),
    ).rejects.toThrow(UpstreamError);

    await expect(
      githubRestJson(
        {
          path: "/rate_limit",
          token: "t",
          fetch: () => Promise.resolve(Response.json({ wrong: true })),
        },
        z.object({ ok: z.boolean() }),
      ),
    ).rejects.toThrow("response did not match schema");
  });

  test("githubRestFetch returns raw response and invokes onResponse", async () => {
    let statusSeen = 0;
    const response = await githubRestFetch({
      path: "/app",
      token: "jwt_123",
      fetch: () => Promise.resolve(new Response("ok", { status: 201 })),
      onResponse: (res) => {
        statusSeen = res.status;
      },
    });
    expect(response.status).toBe(201);
    expect(statusSeen).toBe(201);
  });
});

describe("githubRestPaginate", () => {
  test("follows Link rel=next across pages and invokes onPage", async () => {
    const pagesVisited: number[] = [];
    const items = await githubRestPaginate({
      path: "/items?page=1",
      token: "tok",
      itemSchema: z.object({ id: z.number() }),
      fetch: (input) => {
        const url = String(input);
        if (url.endsWith("page=2")) {
          return Promise.resolve(Response.json([{ id: 2 }]));
        }
        return Promise.resolve(
          Response.json([{ id: 1 }], {
            headers: {
              link: '<https://api.github.com/items?page=2>; rel="next"',
            },
          }),
        );
      },
      onPage: ({ page }) => {
        pagesVisited.push(page);
      },
    });

    expect(items).toEqual([{ id: 1 }, { id: 2 }]);
    expect(pagesVisited).toEqual([1, 2]);
  });

  test("throws UpstreamError when maxPages is exceeded", async () => {
    await expect(
      githubRestPaginate({
        path: "/items",
        token: "tok",
        itemSchema: z.object({ id: z.number() }),
        maxPages: 2,
        fetch: () =>
          Promise.resolve(
            Response.json([{ id: 1 }], {
              headers: {
                link: '<https://api.github.com/items?page=next>; rel="next"',
              },
            }),
          ),
      }),
    ).rejects.toThrow("pagination exceeded 2 pages");
  });
});

describe("githubRawRepoFile", () => {
  test("fetches raw file text with encoded path and ref, and returns undefined on 404", async () => {
    let seenUrl = "";
    let seenAccept = "";
    const fakeFetch: Fetch = (input, init) => {
      seenUrl = String(input);
      const headers = new Headers(init?.headers);
      seenAccept = headers.get("accept") ?? "";
      return Promise.resolve(new Response("hello world", { status: 200 }));
    };

    const content = await githubRawRepoFile({
      owner: "shepherdjerred",
      name: "monorepo",
      path: "/packages/ops-clients/package.json",
      ref: "main",
      token: "tok",
      fetch: fakeFetch,
    });

    expect(content).toBe("hello world");
    expect(seenUrl).toBe(
      `${GITHUB_API_URL}/repos/shepherdjerred/monorepo/contents/packages/ops-clients/package.json?ref=main`,
    );
    expect(seenAccept).toBe("application/vnd.github.raw+json");

    const missing = await githubRawRepoFile({
      owner: "shepherdjerred",
      name: "monorepo",
      path: "missing.txt",
      token: "tok",
      fetch: () => Promise.resolve(new Response("not found", { status: 404 })),
    });
    expect(missing).toBeUndefined();
  });

  test("throws UpstreamError on non-404 failures", async () => {
    await expect(
      githubRawRepoFile({
        owner: "o",
        name: "n",
        path: "file.txt",
        token: "tok",
        fetch: () => Promise.resolve(new Response("boom", { status: 502 })),
      }),
    ).rejects.toThrow(UpstreamError);
  });
});

describe("githubGraphql", () => {
  test("posts GraphQL query with canonical headers and validates data", async () => {
    let seenUrl = "";
    const fakeFetch: Fetch = (input) => {
      seenUrl = String(input);
      return Promise.resolve(
        Response.json({ data: { viewer: { login: "octocat" } } }),
      );
    };

    const data = await githubGraphql(
      {
        token: "tok",
        query: "query { viewer { login } }",
        fetch: fakeFetch,
      },
      z.object({ viewer: z.object({ login: z.string() }) }),
    );

    expect(seenUrl).toBe(GITHUB_GRAPHQL_URL);
    expect(data).toEqual({ viewer: { login: "octocat" } });
  });

  test("throws UpstreamError when GraphQL returns errors", async () => {
    await expect(
      githubGraphql(
        {
          token: "tok",
          query: "query { viewer { login } }",
          fetch: () =>
            Promise.resolve(
              Response.json({ errors: [{ message: "Bad credentials" }] }),
            ),
        },
        z.object({ viewer: z.object({ login: z.string() }) }),
      ),
    ).rejects.toThrow("Bad credentials");
  });
});
