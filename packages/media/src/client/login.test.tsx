import {
  environmentManager,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UserSchema } from "#shared/contract.ts";
import { ApiError, queryClient, sessionBoundary } from "./api.ts";
import { Login, plexLoginFlow } from "./login.tsx";

const member = UserSchema.parse({
  id: "00000000-0000-4000-8000-000000000010",
  plexAccountId: "plex-member-1",
  displayName: "Member One",
  role: "member",
  restricted: false,
  version: 1,
});

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

function storedLogin(id: string, expiresAt = "2099-01-01T00:00:00.000Z") {
  return memoryStorage({
    [plexLoginFlow.storageKey]: JSON.stringify({ id, expiresAt }),
  });
}

function errorResponse(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}

function stubBrowser(options: {
  pathname?: string;
  search?: string;
  hash?: string;
  historyState?: unknown;
  storage?: ReturnType<typeof memoryStorage>;
}) {
  const storage = options.storage ?? memoryStorage();
  const assigned: string[] = [];
  const replaced: { state: unknown; url: string }[] = [];
  const location = {
    pathname: options.pathname ?? "/",
    search: options.search ?? "",
    hash: options.hash ?? "",
    assign: vi.fn((url: string) => {
      assigned.push(url);
    }),
  };
  const history = {
    state: options.historyState ?? { idx: 0 },
    replaceState: vi.fn((state: unknown, _unused: string, url: string) => {
      replaced.push({ state, url });
      const parsed = new URL(url, "https://media.fixture");
      location.pathname = parsed.pathname;
      location.search = parsed.search;
      location.hash = parsed.hash;
    }),
  };
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", history);
  vi.stubGlobal("window", { location, history, sessionStorage: storage });
  return { storage, location, history, assigned, replaced };
}

function renderLogin() {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Login />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  environmentManager.setIsServer(() => false);
  sessionBoundary.publish(
    null,
    sessionBoundary.getSnapshot().generation,
    "logout",
  );
  queryClient.clear();
});

afterEach(() => {
  environmentManager.setIsServer(() => true);
  vi.useRealTimers();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("Login artwork and markup (SJ-267)", () => {
  test("renders decorative inline SVG artwork with no font star glyph or inline styles", () => {
    stubBrowser({});
    const html = renderLogin();
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html).toContain("<clipPath");
    expect(html).toContain("Sign in with Plex");
    expect(html).not.toContain("✦");
    expect(html).not.toContain("Continue to Plex");
    expect(html).not.toContain("style=");
    expect(html).not.toContain("data:");
  });
});

describe("Single-tab Plex OAuth handoff (SJ-266)", () => {
  test("start saves pending login to sessionStorage and redirects the same tab", async () => {
    const browser = stubBrowser({});
    const authorizationUrl =
      "https://app.plex.tv/auth#?clientID=fixture&code=ABC&forwardUrl=https%3A%2F%2Fmedia.fixture%2F%3Fplex_login%3Dlogin-1";
    const expiresAt = "2099-01-01T00:00:00.000Z";
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            { id: "login-1", authorizationUrl, expiresAt },
            { status: 201 },
          ),
        ),
      ),
    );

    await plexLoginFlow.start();
    expect(browser.assigned).toEqual([authorizationUrl]);
    expect(
      JSON.parse(browser.storage.values.get(plexLoginFlow.storageKey) ?? "{}"),
    ).toEqual({ id: "login-1", expiresAt });
  });

  test("strips ?plex_login via history.replaceState without losing other params, hash, or state", () => {
    const browser = stubBrowser({
      pathname: "/library",
      search: "?filter=movies&plex_login=login-42&sort=recent",
      hash: "#watch",
      historyState: { key: "router-key", idx: 2 },
    });

    expect(plexLoginFlow.readPending()).toEqual({ id: "login-42" });
    expect(plexLoginFlow.stripUrlParam()).toBe(true);
    expect(browser.replaced).toEqual([
      {
        state: { key: "router-key", idx: 2 },
        url: "/library?filter=movies&sort=recent#watch",
      },
    ]);
    // Second strip is a no-op once removed.
    expect(plexLoginFlow.stripUrlParam()).toBe(false);
    expect(browser.replaced).toHaveLength(1);
  });

  test("restores pending login from sessionStorage backup and discards expired entries", () => {
    const browser = stubBrowser({ storage: storedLogin("backup-id") });
    expect(
      plexLoginFlow.readPending(Date.parse("2026-12-28T00:00:00.000Z")),
    ).toEqual({
      id: "backup-id",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });

    const html = renderLogin();
    expect(html).toContain("Finishing sign-in with Plex…");
    expect(html).toContain('role="status"');
    expect(html).toContain("Start over");
    expect(html).not.toContain("Sign in with Plex");

    // Once expired, backup is ignored and cleared.
    expect(
      plexLoginFlow.readPending(Date.parse("2099-01-02T00:00:00.000Z")),
    ).toBeNull();
    expect(browser.storage.values.has(plexLoginFlow.storageKey)).toBe(false);
  });

  test("renders pending state when returning with ?plex_login in URL", () => {
    stubBrowser({ search: "?plex_login=returning-id" });
    const html = renderLogin();
    expect(html).toContain("Finishing sign-in with Plex…");
    expect(html).toContain("Start over");
  });
});

describe("Plex login polling (SJ-266)", () => {
  test("auto-polls every 1500ms until authenticated and clears sessionStorage on completion", async () => {
    vi.useFakeTimers();
    const browser = stubBrowser({ storage: storedLogin("poll-id") });
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        expect(url).toBe("/api/v1/auth/plex/poll/poll-id");
        attempts += 1;
        return Promise.resolve(
          attempts === 1
            ? Response.json({ status: "pending" }, { status: 202 })
            : Response.json({
                status: "authenticated",
                user: member,
                csrfToken: "csrf-1",
              }),
        );
      }),
    );

    expect(plexLoginFlow.pollIntervalMs).toBe(1500);
    expect(
      plexLoginFlow.refetchInterval({
        state: { status: "success", data: { status: "pending" } },
      }),
    ).toBe(1500);
    expect(
      plexLoginFlow.refetchInterval({
        state: { status: "success", data: { status: "authenticated" } },
      }),
    ).toBe(false);
    expect(plexLoginFlow.refetchInterval({ state: { status: "error" } })).toBe(
      false,
    );

    const observer = new QueryObserver(queryClient, {
      queryKey: ["plex-login", "poll-id"],
      queryFn: () => plexLoginFlow.poll("poll-id"),
      refetchInterval: plexLoginFlow.refetchInterval,
    });
    const unsubscribe = observer.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(1);
      expect(observer.getCurrentResult().data).toEqual({ status: "pending" });
      await vi.advanceTimersByTimeAsync(1499);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(2);
      expect(sessionBoundary.getSnapshot().user).toEqual(member);
      expect(browser.storage.values.has(plexLoginFlow.storageKey)).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(attempts).toBe(2);
    } finally {
      unsubscribe();
      observer.destroy();
    }
  });

  test("clearing pending login and removing its query stops further polling", async () => {
    vi.useFakeTimers();
    const browser = stubBrowser({
      search: "?plex_login=cancel-id",
      storage: storedLogin("cancel-id"),
    });
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        attempts += 1;
        return Promise.resolve(
          Response.json({ status: "pending" }, { status: 202 }),
        );
      }),
    );

    const observer = new QueryObserver(queryClient, {
      queryKey: ["plex-login", "cancel-id"],
      queryFn: () => plexLoginFlow.poll("cancel-id"),
      refetchInterval: plexLoginFlow.refetchInterval,
    });
    const unsubscribe = observer.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(1);
      plexLoginFlow.clearPending();
      plexLoginFlow.stripUrlParam();
      unsubscribe();
      observer.destroy();
      await queryClient.cancelQueries({
        queryKey: ["plex-login", "cancel-id"],
      });
      queryClient.removeQueries({ queryKey: ["plex-login", "cancel-id"] });
      await vi.advanceTimersByTimeAsync(5000);
      expect(attempts).toBe(1);
      expect(browser.storage.values.has(plexLoginFlow.storageKey)).toBe(false);
      expect(browser.location.search).toBe("");
    } finally {
      unsubscribe();
      observer.destroy();
    }
  });
});

describe("Two-tab login race recovery (SJ-266)", () => {
  const raceCases = [
    [409, "login_consumed", "Login was already completed or expired"],
    [401, "login_expired", "Login expired or belongs to another browser"],
  ] as const;

  test.each(raceCases)(
    "recovers smoothly from two-tab %i (%s) when GET /api/v1/me is already authenticated",
    async (status, code, message) => {
      const browser = stubBrowser({ storage: storedLogin("raced-id") });
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          calls.push(url);
          if (url === "/api/v1/auth/plex/poll/raced-id")
            return Promise.resolve(errorResponse(status, code, message));
          if (url === "/api/v1/me")
            return Promise.resolve(Response.json(member));
          throw new Error(`Unexpected URL ${url}`);
        }),
      );

      await expect(plexLoginFlow.poll("raced-id")).resolves.toEqual({
        status: "authenticated",
        user: member,
      });
      expect(calls).toEqual(["/api/v1/auth/plex/poll/raced-id", "/api/v1/me"]);
      expect(sessionBoundary.getSnapshot().user).toEqual(member);
      expect(browser.storage.values.has(plexLoginFlow.storageKey)).toBe(false);
    },
  );

  test.each(raceCases)(
    "surfaces the %i (%s) error when GET /api/v1/me is still signed out",
    async (status, code, message) => {
      const browser = stubBrowser({ storage: storedLogin("expired-id") });
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          calls.push(url);
          if (url === "/api/v1/auth/plex/poll/expired-id")
            return Promise.resolve(errorResponse(status, code, message));
          if (url === "/api/v1/me")
            return Promise.resolve(
              errorResponse(401, "unauthenticated", "Sign in"),
            );
          throw new Error(`Unexpected URL ${url}`);
        }),
      );

      await expect(plexLoginFlow.poll("expired-id")).rejects.toMatchObject({
        code,
        status,
        message,
      });
      expect(calls).toEqual([
        "/api/v1/auth/plex/poll/expired-id",
        "/api/v1/me",
      ]);
      expect(browser.storage.values.has(plexLoginFlow.storageKey)).toBe(false);
    },
  );

  test("does not mask non-race 403 access denial with a /me recovery lookup", async () => {
    const browser = stubBrowser({ storage: storedLogin("denied-id") });
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        calls.push(url);
        return Promise.resolve(
          errorResponse(
            403,
            "server_access_required",
            "No permitted library access",
          ),
        );
      }),
    );

    const err = await plexLoginFlow
      .poll("denied-id")
      .catch((error: unknown) => error);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "server_access_required", status: 403 });
    expect(calls).toEqual(["/api/v1/auth/plex/poll/denied-id"]);
    expect(browser.storage.values.has(plexLoginFlow.storageKey)).toBe(false);
  });
});
