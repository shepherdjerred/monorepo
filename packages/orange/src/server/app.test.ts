import os from "node:os";
import path from "node:path";
import { reportServerError } from "@shepherdjerred/errors-config/server";
import { listenForServerErrors } from "@shepherdjerred/errors-config/testing";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import { renderOrangeRoute } from "@shepherdjerred/orange/client/entry-server.tsx";
import type {
  Bootstrap,
  HnBehaviorConfig,
  ResolvedRuntimeSecrets,
} from "@shepherdjerred/orange/config.ts";
import { createFixtureCategorizer } from "./categorizer/fixture.ts";
import { createHnMetrics } from "./metrics.ts";
import { createHnApps } from "./app.ts";
import { createFixtureHnProxy } from "./hn-proxy/fixture.ts";
import { HnProxyError, type HnProxy } from "./hn-proxy/types.ts";
import { createFixtureHnUpstream } from "./hn-upstream/fixture.ts";
import { MemoryHnStore } from "./store-memory.ts";

const TEST_ORIGIN = "https://orange.example.test";
const MACHINE_TOKEN = "test-machine-token-0123456789abcdef";

const SessionsResultSchema = z.object({
  result: z.object({ data: z.array(z.unknown()) }),
});

const ItemDetailResultSchema = z.object({
  result: z.object({
    data: z.object({
      descendants: z.number(),
      newCommentIds: z.array(z.number()),
    }),
  }),
});

const FeedResultSchema = z.object({
  result: z.object({
    data: z.object({
      page: z.number(),
      items: z.array(
        z.object({
          id: z.number(),
          rank: z.number().nullable(),
          upvoted: z.boolean(),
          bookmarked: z.boolean(),
          hidden: z.boolean(),
          visited: z.boolean(),
          newCommentsCount: z.number(),
          filteredReason: z.string().nullable(),
          authorNote: z.object({ tag: z.string().nullable() }).nullable(),
        }),
      ),
    }),
  }),
});

function makeSecrets(): ResolvedRuntimeSecrets {
  return {
    cookieEncryptionKey: Buffer.alloc(32, 0x11),
    sessionHmacKey: Buffer.alloc(32, 0x22),
    machineToken: MACHINE_TOKEN,
  };
}

function makeBehavior(
  overrides: Partial<{
    loginEnabled: boolean;
    writesEnabled: boolean;
    rankSnapshotEnabled: boolean;
    loginAllowlist: readonly string[];
  }> = {},
): HnBehaviorConfig {
  return {
    loginEnabled: () => Promise.resolve(overrides.loginEnabled ?? true),
    writesEnabled: () => Promise.resolve(overrides.writesEnabled ?? true),
    rankSnapshotEnabled: () =>
      Promise.resolve(overrides.rankSnapshotEnabled ?? true),
    loginAllowlist: () => Promise.resolve(overrides.loginAllowlist ?? []),
    categorizationEnabled: () => Promise.resolve(true),
    customCategoriesEnabled: () => Promise.resolve(true),
    articleEnrichmentEnabled: () => Promise.resolve(true),
  };
}

function extractSessionCookie(response: Response): string | null {
  for (const header of response.headers.getSetCookie()) {
    if (header.startsWith("orange_session=")) {
      const semi = header.indexOf(";");
      return semi === -1 ? header : header.slice(0, semi);
    }
  }
  return null;
}

async function trpcQuery(
  app: { fetch: (req: Request) => Response | Promise<Response> },
  proc: string,
  options?: { input?: unknown; cookie?: string | null },
): Promise<{ status: number; json: unknown; response: Response }> {
  const query =
    options?.input === undefined
      ? ""
      : `?input=${encodeURIComponent(JSON.stringify(options.input))}`;
  const headers = new Headers();
  if (options?.cookie) {
    headers.set("Cookie", options.cookie);
  }
  const response = await app.fetch(
    new Request(`${TEST_ORIGIN}/trpc/${proc}${query}`, { headers }),
  );
  const json: unknown = await response.json();
  return { status: response.status, json, response };
}

async function trpcMutate(
  app: { fetch: (req: Request) => Response | Promise<Response> },
  proc: string,
  options?: {
    input?: unknown;
    cookie?: string | null;
    origin?: string | null;
    endpoint?: string;
    authorization?: string;
  },
): Promise<{ status: number; json: unknown; response: Response }> {
  const endpoint = options?.endpoint ?? "/trpc";
  const headers = new Headers({ "Content-Type": "application/json" });
  if (options?.origin !== null) {
    headers.set("Origin", options?.origin ?? TEST_ORIGIN);
  }
  if (options?.cookie) {
    headers.set("Cookie", options.cookie);
  }
  if (options?.authorization !== undefined) {
    headers.set("Authorization", options.authorization);
  }
  const response = await app.fetch(
    new Request(`${TEST_ORIGIN}${endpoint}/${proc}`, {
      method: "POST",
      headers,
      body: JSON.stringify(options?.input ?? {}),
    }),
  );
  const json: unknown = await response.json();
  return { status: response.status, json, response };
}

function createTestHarness(options?: {
  environment?: Bootstrap["ENVIRONMENT"];
  behavior?: HnBehaviorConfig;
  proxy?: HnProxy;
  clientDistDir?: string;
  reportError?: typeof reportServerError;
}) {
  const store = new MemoryHnStore();
  const upstream = createFixtureHnUpstream();
  const proxy = options?.proxy ?? createFixtureHnProxy(upstream);
  const behavior = options?.behavior ?? makeBehavior();
  const metrics = createHnMetrics();
  const apps = createHnApps({
    store,
    upstream,
    proxy,
    behavior,
    metrics,
    categorizer: createFixtureCategorizer({
      store,
      upstream,
      behavior,
      metrics,
    }),
    secrets: makeSecrets(),
    publicOrigin: TEST_ORIGIN,
    environment: options?.environment ?? "production",
    clientDistDir: options?.clientDistDir ?? "/nonexistent-hn-dist",
    renderRoute: renderOrangeRoute,
    reportError: options?.reportError,
  });
  return { store, upstream, proxy, apps };
}

test("both tRPC surfaces report failures and upstream outages, not refusals", async () => {
  const errors = listenForServerErrors();
  onTestFinished(errors.stop);
  const fixtureProxy = createFixtureHnProxy(createFixtureHnUpstream());
  const { apps } = createTestHarness({
    reportError: reportServerError,
    behavior: {
      ...makeBehavior(),
      rankSnapshotEnabled: () => Promise.reject(new Error("flags unreadable")),
    },
    proxy: {
      ...fixtureProxy,
      loginWithPassword: () =>
        Promise.reject(new HnProxyError("HN_UPSTREAM_ERROR", "HN is down")),
    },
  });
  const snapshot = {
    endpoint: "/internal/trpc",
    origin: null,
    authorization: `Bearer ${MACHINE_TOKEN}`,
  };
  const failed = await trpcMutate(apps.internalApp, "snapshot.run", snapshot);
  const refused = await trpcMutate(apps.internalApp, "snapshot.run", {
    ...snapshot,
    authorization: "Bearer wrong",
  });
  const login = await trpcMutate(apps.publicApp, "auth.loginWithPassword", {
    input: { username: "someone", password: "fixture" },
  });
  const signedOut = await trpcMutate(apps.publicApp, "hnActions.vote", {
    input: { itemId: 1, direction: "up" },
  });
  expect([
    failed.status,
    refused.status,
    login.status,
    signedOut.status,
  ]).toEqual([500, 401, 502, 401]);
  const sent = await errors.sent();
  expect(sent).toHaveLength(3);
  expect(sent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: "flags unreadable",
        tags: expect.objectContaining({
          surface: "internal",
          route: "trpc/snapshot.run",
        }),
      }),
      expect.objectContaining({
        tags: expect.objectContaining({ operation: "internal-auth" }),
      }),
      expect.objectContaining({
        message: "HN is down",
        tags: expect.objectContaining({
          surface: "public",
          route: "trpc/auth.loginWithPassword",
        }),
      }),
    ]),
  );
});

async function cleanupStaticDir(staticDir: string): Promise<void> {
  const files = [
    path.join(staticDir, "index.html"),
    path.join(staticDir, "assets", "app-abc123.js"),
    path.join(staticDir, "manifest.webmanifest"),
  ];
  await Promise.all(
    files.map(async (filePath) => {
      try {
        await Bun.file(filePath).delete();
      } catch {
        // ignore if already removed
      }
    }),
  );
}

describe("surface isolation, static caching, and CSRF protection", () => {
  const staticDir = path.join(
    os.tmpdir(),
    `hn-app-test-${crypto.randomUUID()}`,
  );

  beforeAll(async () => {
    await Bun.write(
      path.join(staticDir, "index.html"),
      '<!doctype html><html><head><script>window.__hnTheme="dark";</script></head><body><div id="root"></div></body></html>',
    );
    await Bun.write(
      path.join(staticDir, "assets", "app-abc123.js"),
      "console.log('hn');",
    );
    await Bun.write(
      path.join(staticDir, "manifest.webmanifest"),
      '{"name":"HN"}',
    );
  });

  afterAll(async () => {
    await cleanupStaticDir(staticDir);
  });

  test("enforces listener separation across public, internal, and metrics apps", async () => {
    const { apps } = createTestHarness({ clientDistDir: staticDir });

    const pubHealth = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/healthz`),
    );
    const pubReady = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/readyz`),
    );
    expect(pubHealth.status).toBe(200);
    expect(pubReady.status).toBe(200);

    const pubMetrics = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/metrics`),
    );
    expect(pubMetrics.status).toBe(404);

    const pubInternal = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/internal/trpc/snapshot.run`, {
        method: "POST",
        headers: { Authorization: `Bearer ${MACHINE_TOKEN}` },
      }),
    );
    expect(pubInternal.status).toBe(404);

    const intHealth = await apps.internalApp.fetch(
      new Request(`${TEST_ORIGIN}/healthz`),
    );
    expect(intHealth.status).toBe(200);

    const unauthSnap = await trpcMutate(apps.internalApp, "snapshot.run", {
      endpoint: "/internal/trpc",
      origin: null,
    });
    expect(unauthSnap.status).toBe(401);

    const badTokenSnap = await trpcMutate(apps.internalApp, "snapshot.run", {
      endpoint: "/internal/trpc",
      origin: null,
      authorization: "Bearer wrong-token",
    });
    expect(badTokenSnap.status).toBe(401);

    const okSnap = await trpcMutate(apps.internalApp, "snapshot.run", {
      endpoint: "/internal/trpc",
      origin: null,
      authorization: `Bearer ${MACHINE_TOKEN}`,
    });
    expect(okSnap.status).toBe(200);
    expect(okSnap.json).toMatchObject({
      result: {
        data: {
          skippedByFlag: false,
          upserted: expect.any(Number),
          frontPageCount: expect.any(Number),
        },
      },
    });

    const metHealth = await apps.metricsApp.fetch(
      new Request(`${TEST_ORIGIN}/healthz`),
    );
    expect(metHealth.status).toBe(200);
    const metricsRes = await apps.metricsApp.fetch(
      new Request(`${TEST_ORIGIN}/metrics`),
    );
    expect(metricsRes.status).toBe(200);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain("orange_http_requests_total");
    expect(metricsText).toContain(
      'orange_proxy_circuit_open{service="orange"} 0',
    );
  });

  test("serves static assets with proper cache headers and CSP hashes for inline scripts", async () => {
    const { apps } = createTestHarness({ clientDistDir: staticDir });

    const assetRes = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/assets/app-abc123.js`),
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(assetRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(assetRes.headers.get("x-frame-options")).toBe("DENY");

    const missingAsset = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/assets/does-not-exist.js`),
    );
    expect(missingAsset.status).toBe(404);

    const manifestRes = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/manifest.webmanifest`),
    );
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("cache-control")).toBe(
      "public, max-age=3600",
    );

    const spaRes = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/chrono`),
    );
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("cache-control")).toBe(
      "public, max-age=15, stale-while-revalidate=60",
    );
    expect(spaRes.headers.get("vary")).toBe("Cookie");
    const csp = spaRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("https://t.sjer.red");
    expect(csp).toContain("'sha256-");
    expect(csp).not.toContain(
      "script-src 'self' https://t.sjer.red 'unsafe-inline'",
    );
  });

  test("puts the first answers in the page, without letting them end the script", async () => {
    const { apps, upstream } = createTestHarness({ clientDistDir: staticDir });
    upstream.addStory("alice", "</script><script>alert(1)</script>");

    const page = await apps.publicApp.fetch(new Request(`${TEST_ORIGIN}/new`));
    const html = await page.text();
    const text = /id="orange-data">(.*?)<\/script>/su.exec(html)?.[1];
    expect(text).not.toContain("<");
    const payload: unknown = JSON.parse(text ?? "");
    expect(payload).toMatchObject({
      renderedAt: expect.any(Number),
      queries: [
        { path: "auth.me", data: { authenticated: false } },
        { path: "categories.list", input: {} },
        {
          path: "feeds.list",
          input: { kind: "new", page: 1 },
          data: {
            items: expect.arrayContaining([
              expect.objectContaining({
                title: "</script><script>alert(1)</script>",
              }),
            ]),
          },
        },
      ],
    });

    const settings = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/settings`),
    );
    expect(await settings.text()).not.toContain("feeds.");
  });

  test.each([
    ["fails", () => Promise.reject(new Error("database is down"))],
    ["never answers", () => Promise.withResolvers<null>().promise],
  ])("the page still loads when the database %s", async (_, lookup) => {
    const { apps, store } = createTestHarness({ clientDistDir: staticDir });
    vi.spyOn(console, "error").mockReturnValue();
    vi.spyOn(store, "findSessionByTokenHash").mockImplementation(lookup);
    const page = await apps.publicApp.fetch(
      new Request(`${TEST_ORIGIN}/`, {
        headers: { cookie: "orange_session=anything" },
      }),
    );
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<div id="root">');
  });

  test("enforces strict Origin CSRF checks on state-changing tRPC requests", async () => {
    const { apps } = createTestHarness({ environment: "production" });

    const missingOrigin = await trpcMutate(apps.publicApp, "auth.logout", {
      origin: null,
    });
    expect(missingOrigin.status).toBe(403);

    const evilOrigin = await trpcMutate(apps.publicApp, "auth.logout", {
      origin: "https://evil.example",
    });
    expect(evilOrigin.status).toBe(403);

    const localhostInProd = await trpcMutate(apps.publicApp, "auth.logout", {
      origin: "http://127.0.0.1:7452",
    });
    expect(localhostInProd.status).toBe(403);

    const validProd = await trpcMutate(apps.publicApp, "auth.logout", {
      origin: TEST_ORIGIN,
    });
    expect(validProd.status).toBe(200);

    const devHarness = createTestHarness({ environment: "development" });
    const localhostInDev = await trpcMutate(
      devHarness.apps.publicApp,
      "auth.logout",
      { origin: "http://127.0.0.1:7452" },
    );
    expect(localhostInDev.status).toBe(200);
  });
});

describe("auth lifecycle", () => {
  test("handles login, session cookies, allowlist, and logout lifecycle", async () => {
    const { apps } = createTestHarness();

    const anonMe = await trpcQuery(apps.publicApp, "auth.me");
    expect(anonMe.status).toBe(200);
    expect(anonMe.json).toMatchObject({
      result: { data: { authenticated: false, account: null } },
    });

    const badLogin = await trpcMutate(
      apps.publicApp,
      "auth.loginWithPassword",
      { input: { username: "pg", password: "wrong" } },
    );
    expect(badLogin.status).toBe(401);
    expect(badLogin.json).toMatchObject({
      error: {
        data: { hnError: { hnCode: "HN_INVALID_CREDENTIALS" } },
      },
    });

    const loginRes = await trpcMutate(
      apps.publicApp,
      "auth.loginWithPassword",
      { input: { username: "pg", password: "password" } },
    );
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.response);
    expect(cookie).not.toBeNull();
    const rawSetCookie = loginRes.response.headers.get("set-cookie") ?? "";
    expect(rawSetCookie).toContain("HttpOnly");
    expect(rawSetCookie).toContain("SameSite=Lax");
    expect(rawSetCookie).toContain("Secure");

    const authedMe = await trpcQuery(apps.publicApp, "auth.me", { cookie });
    expect(authedMe.json).toMatchObject({
      result: {
        data: {
          authenticated: true,
          account: { hnUsername: "pg", hnSessionValid: true },
        },
      },
    });

    const secondLogin = await trpcMutate(
      apps.publicApp,
      "auth.loginWithCookie",
      { input: { cookie: "pg&fixture-token" } },
    );
    const secondCookie = extractSessionCookie(secondLogin.response);
    expect(secondCookie).not.toBeNull();

    const sessionsBefore = await trpcQuery(
      apps.publicApp,
      "auth.listSessions",
      { cookie },
    );
    const parsedSessions = SessionsResultSchema.parse(sessionsBefore.json);
    expect(parsedSessions.result.data).toHaveLength(2);

    await trpcMutate(apps.publicApp, "auth.logoutOtherSessions", { cookie });
    const secondAfterRevoke = await trpcQuery(apps.publicApp, "auth.me", {
      cookie: secondCookie,
    });
    expect(secondAfterRevoke.json).toMatchObject({
      result: { data: { authenticated: false } },
    });

    const logoutRes = await trpcMutate(apps.publicApp, "auth.logout", {
      cookie,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.response.headers.get("set-cookie")).toContain("Max-Age=0");

    const afterLogout = await trpcQuery(apps.publicApp, "auth.me", { cookie });
    expect(afterLogout.json).toMatchObject({
      result: { data: { authenticated: false } },
    });

    const restricted = createTestHarness({
      behavior: makeBehavior({ loginAllowlist: ["dang"] }),
    });
    const blocked = await trpcMutate(
      restricted.apps.publicApp,
      "auth.loginWithPassword",
      { input: { username: "pg", password: "password" } },
    );
    expect(blocked.status).toBe(403);
  });
});

describe("personal library, visits, and proxy actions", () => {
  test("supports notes, bookmarks, hide, mute filters, visits, and HN write actions", async () => {
    const { apps, upstream } = createTestHarness();

    const unauthNotes = await trpcQuery(apps.publicApp, "notes.list");
    expect(unauthNotes.status).toBe(401);

    const loginRes = await trpcMutate(
      apps.publicApp,
      "auth.loginWithPassword",
      { input: { username: "pg", password: "password" } },
    );
    const cookie = extractSessionCookie(loginRes.response);

    const noteRes = await trpcMutate(apps.publicApp, "notes.upsert", {
      cookie,
      input: {
        targetUsername: "tptacek",
        note: "Security insights",
        tag: "security",
        color: "AMBER",
        muted: false,
      },
    });
    expect(noteRes.status).toBe(200);

    await trpcMutate(apps.publicApp, "library.toggleBookmark", {
      cookie,
      input: {
        itemId: 40_001_001,
        saved: true,
        titleSnapshot: "Rust 1.92",
      },
    });
    await trpcMutate(apps.publicApp, "library.toggleLocalHide", {
      cookie,
      input: { itemId: 40_001_002, hidden: true },
    });
    const addedFilter = await trpcMutate(
      apps.publicApp,
      "library.addMuteFilter",
      { cookie, input: { kind: "DOMAIN", pattern: "sqlite.org" } },
    );
    expect(addedFilter.status).toBe(200);

    const voteRes = await trpcMutate(apps.publicApp, "hnActions.vote", {
      cookie,
      input: { itemId: 40_001_001, direction: "up" },
    });
    expect(voteRes.status).toBe(200);

    const initialDetail = await trpcQuery(apps.publicApp, "items.detail", {
      cookie,
      input: { id: 40_001_001 },
    });
    const detailData = ItemDetailResultSchema.parse(initialDetail.json).result
      .data;
    expect(detailData.newCommentIds).toEqual([]);

    await trpcMutate(apps.publicApp, "items.markVisited", {
      cookie,
      input: {
        id: 40_001_001,
        commentCount: detailData.descendants,
        maxSeenCommentId: 40_002_008,
      },
    });

    const newCommentId = upstream.addComment(
      40_001_001,
      "danluu",
      "Fresh benchmark numbers",
    );

    const feedRes = await trpcQuery(apps.publicApp, "feeds.list", {
      cookie,
      input: { kind: "top", page: 1 },
    });
    expect(feedRes.status).toBe(200);
    const feedItems = FeedResultSchema.parse(feedRes.json).result.data;

    expect(feedItems.page).toBe(1);
    const first = feedItems.items.find((s) => s.id === 40_001_001);
    expect(first).toMatchObject({
      rank: 1,
      upvoted: true,
      bookmarked: true,
      visited: true,
      newCommentsCount: 1,
      authorNote: { tag: "security" },
    });
    expect(feedItems.items.find((s) => s.id === 40_001_002)?.hidden).toBe(true);
    expect(
      feedItems.items.find((s) => s.id === 40_001_003)?.filteredReason,
    ).toBe("domain:sqlite.org");

    const updatedDetail = await trpcQuery(apps.publicApp, "items.detail", {
      cookie,
      input: { id: 40_001_001 },
    });
    expect(updatedDetail.json).toMatchObject({
      result: { data: { newCommentIds: [newCommentId] } },
    });

    const exported = await trpcQuery(apps.publicApp, "notes.exportJson", {
      cookie,
    });
    expect(exported.json).toMatchObject({
      result: {
        data: {
          version: 1,
          notes: [expect.objectContaining({ targetUsername: "tptacek" })],
          muteFilters: [expect.objectContaining({ pattern: "sqlite.org" })],
        },
      },
    });

    const deleted = await trpcMutate(apps.publicApp, "notes.delete", {
      cookie,
      input: { targetUsername: "tptacek" },
    });
    expect(deleted.json).toMatchObject({
      result: { data: { deleted: true } },
    });
  });

  test("marks hnSessionValid=false when proxy reports HN_SESSION_EXPIRED and respects snapshot flag", async () => {
    const baseUpstream = createFixtureHnUpstream();
    const baseProxy = createFixtureHnProxy(baseUpstream);
    const expiringProxy: HnProxy = {
      ...baseProxy,
      vote: () =>
        Promise.reject(
          new HnProxyError("HN_SESSION_EXPIRED", "Cookie expired", {
            fallbackUrl: "https://news.ycombinator.com/item?id=40001001",
          }),
        ),
    };
    const { apps } = createTestHarness({
      proxy: expiringProxy,
      behavior: makeBehavior({ rankSnapshotEnabled: false }),
    });

    const loginRes = await trpcMutate(
      apps.publicApp,
      "auth.loginWithPassword",
      { input: { username: "pg", password: "password" } },
    );
    const cookie = extractSessionCookie(loginRes.response);

    const voteRes = await trpcMutate(apps.publicApp, "hnActions.vote", {
      cookie,
      input: { itemId: 40_001_001, direction: "up" },
    });
    expect(voteRes.status).toBe(401);
    expect(voteRes.json).toMatchObject({
      error: {
        data: {
          hnError: {
            hnCode: "HN_SESSION_EXPIRED",
            fallbackUrl: "https://news.ycombinator.com/item?id=40001001",
          },
        },
      },
    });

    const meAfter = await trpcQuery(apps.publicApp, "auth.me", { cookie });
    expect(meAfter.json).toMatchObject({
      result: { data: { account: { hnSessionValid: false } } },
    });

    const snapSkipped = await trpcMutate(apps.internalApp, "snapshot.run", {
      endpoint: "/internal/trpc",
      origin: null,
      authorization: `Bearer ${MACHINE_TOKEN}`,
    });
    expect(snapSkipped.status).toBe(200);
    expect(snapSkipped.json).toMatchObject({
      result: {
        data: {
          skippedByFlag: true,
          fetched: 0,
          upserted: 0,
          frontPageCount: 0,
          backfilled: 0,
        },
      },
    });
  });
});
