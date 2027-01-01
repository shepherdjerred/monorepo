import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultHostCliExecutor } from "#src/node/broker-executors.ts";
import { DEFAULT_FEEDS_URL, runFeedsCli } from "#src/node/feeds-cli.ts";
import { DEFAULT_MEDIA_URL, runMediaCli } from "#src/node/media-cli.ts";
import {
  jsonCookie,
  makeRecorder,
  mediaStubHandler,
  parseJson,
  SAMPLE_FEEDS_SUMMARY,
  SAMPLE_POLL_SUMMARY,
  trpcOk,
} from "#src/node/media/media-feeds.test-support.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-media-test-");

describe("runFeedsCli", () => {
  it("renders summary, serializes entries input, and filters failing feeds", async () => {
    const { calls, fetchFn } = makeRecorder((call) => {
      if (call.url.includes("/trpc/summary.get")) {
        return trpcOk(SAMPLE_FEEDS_SUMMARY);
      }
      if (call.url.includes("/trpc/entries.list")) {
        return trpcOk({
          items: [
            {
              id: 101,
              title: "Bun 1.4",
              url: "https://bun.sh/1.4",
              publishedAt: 1_795_575_700,
              isRead: false,
              isStarred: true,
              feed: { id: 3, title: "Bun Blog", category: "Tech" },
            },
          ],
          totalMatching: 4,
          nextCursor: 99,
        });
      }
      return trpcOk({
        feeds: [
          {
            id: 1,
            title: "OK",
            category: "AI",
            unreadCount: 2,
            consecutiveFailures: 0,
          },
          {
            id: 2,
            title: "Bad",
            category: "AI",
            unreadCount: 0,
            consecutiveFailures: 4,
            lastError: "Down",
          },
        ],
      });
    });

    const textRes = await runFeedsCli(["summary"], { fetchFn });
    expect(textRes.ok).toBe(true);
    expect(textRes.stdout).toContain("unread=12");
    expect(calls[0]?.url).toBe(`${DEFAULT_FEEDS_URL}/trpc/summary.get`);

    expect(calls[0]?.headers.get("Authorization")).toBeNull();

    const jsonRes = await runFeedsCli(["--json", "summary"], {
      fetchFn,
      token: "synthetic-token",
    });
    expect(calls[1]?.headers.get("Authorization")).toBe(
      "Bearer synthetic-token",
    );
    expect(parseJson(jsonRes.stdout)).toEqual(SAMPLE_FEEDS_SUMMARY);

    const entriesRes = await runFeedsCli(
      "entries --view starred --category Tech --feed-id 3 -q bun --limit 10 --cursor 200".split(
        " ",
      ),
      { fetchFn },
    );
    expect(entriesRes.stdout).toContain("#101 [unread ★]");
    const inputParam = new URL(calls[2]?.url ?? "").searchParams.get("input");
    expect(parseJson(inputParam)).toEqual({
      view: "starred",
      category: "Tech",
      feedId: 3,
      q: "bun",
      limit: 10,
      cursor: 200,
    });

    const failingRes = await runFeedsCli(["list", "--failing"], { fetchFn });
    expect(failingRes.stdout).toContain("Bad");
    expect(failingRes.stdout).not.toContain("OK");
  });

  it("sends Origin on mutations and reports HTTP errors", async () => {
    const { calls, fetchFn } = makeRecorder((call) =>
      call.url.endsWith("/trpc/refresh.run")
        ? trpcOk(SAMPLE_POLL_SUMMARY)
        : trpcOk({ updated: 2 }),
    );
    const opts = { baseUrl: DEFAULT_FEEDS_URL, fetchFn };
    const r1 = await runFeedsCli(["mark-read", "10", "11"], opts);
    const r2 = await runFeedsCli(["star", "10", "--unstar"], opts);
    const r3 = await runFeedsCli(
      "mark-all-read --category AI --exclude-starred".split(" "),
      opts,
    );
    const r4 = await runFeedsCli(["refresh"], opts);
    expect([r1.ok, r2.ok, r3.ok, r4.ok]).toEqual([true, true, true, true]);
    expect(r4.stdout).toContain("Refreshed 20 feeds");

    for (const call of calls) {
      expect(call.method).toBe("POST");
      expect(call.headers.get("origin")).toBe(DEFAULT_FEEDS_URL);
      expect(call.headers.get("content-type")).toBe("application/json");
    }
    expect(parseJson(calls[0]?.body)).toEqual({ ids: [10, 11], isRead: true });
    expect(parseJson(calls[1]?.body)).toEqual({ ids: [10], isStarred: false });
    expect(parseJson(calls[2]?.body)).toEqual({
      category: "AI",
      excludeStarred: true,
    });

    const errFetch = makeRecorder(() =>
      Response.json(
        { error: { message: "same-origin required" } },
        { status: 403 },
      ),
    ).fetchFn;
    const errRes = await runFeedsCli(["refresh"], { fetchFn: errFetch });
    expect(errRes.ok).toBe(false);
    expect(errRes.stderr).toContain("HTTP 403");
    const helpRes = await runFeedsCli([]);
    expect(helpRes.stdout).toContain("Usage: feeds");
  });
});

describe("runMediaCli auth", () => {
  it("completes Plex auth start + poll with 0600 files and never leaks tokens", async () => {
    const secretsDir = await makeTempDir("iris-media-auth-");
    const [loginTok, sessTok, csrfTok] = ["sec-login", "sec-sess", "sec-csrf"];
    let pollCount = 0;
    const { calls, fetchFn } = makeRecorder((call) => {
      if (call.url.endsWith("/plex/start")) {
        return jsonCookie(
          {
            id: "login-42",
            authorizationUrl: "https://app.plex.tv/auth#?pin=42",
            expiresAt: "2026-12-28T09:00:00Z",
          },
          201,
          `__Host-media-login=${loginTok}; Path=/; HttpOnly; Secure`,
        );
      }
      if (call.url.endsWith("/plex/poll/login-42")) {
        pollCount += 1;
        if (pollCount === 1) {
          return Response.json({ status: "pending" }, { status: 202 });
        }
        const headers = new Headers();
        headers.append(
          "Set-Cookie",
          `__Host-media-session=${sessTok}; Path=/; HttpOnly; Secure`,
        );
        headers.append("Set-Cookie", `__Host-media-csrf=${csrfTok}; Secure`);
        return Response.json(
          {
            status: "authenticated",
            user: { id: "u1", displayName: "Jerred", role: "owner" },
            csrfToken: csrfTok,
          },
          { status: 200, headers },
        );
      }
      return Response.json({ id: "u1", displayName: "Jerred", role: "owner" });
    });

    const startRes = await runMediaCli(["auth", "start"], {
      secretsDir,
      fetchFn,
    });
    expect(startRes.ok).toBe(true);
    expect(startRes.stdout).toContain("https://app.plex.tv/auth#?pin=42");
    expect(startRes.stdout).not.toContain(loginTok);

    const loginPath = path.join(secretsDir, "media-login.json");
    const loginStat = await stat(loginPath);
    expect(loginStat.mode & 0o777).toBe(0o600);

    const pendingRes = await runMediaCli(["auth", "poll"], {
      secretsDir,
      fetchFn,
    });
    expect(pendingRes.stdout).toContain("pending");
    expect(calls[1]?.headers.get("cookie")).toBe(
      `__Host-media-login=${loginTok}`,
    );
    expect(calls[1]?.headers.get("origin")).toBe(DEFAULT_MEDIA_URL);

    const doneRes = await runMediaCli(["auth", "poll", "--json"], {
      secretsDir,
      fetchFn,
    });
    expect(doneRes.ok).toBe(true);
    for (const secret of [loginTok, sessTok, csrfTok]) {
      expect(doneRes.stdout).not.toContain(secret);
      expect(doneRes.stderr).not.toContain(secret);
    }

    const sessionPath = path.join(secretsDir, "media-session.json");
    const sessionStat = await stat(sessionPath);
    expect(sessionStat.mode & 0o777).toBe(0o600);
    expect(parseJson(await readFile(sessionPath, "utf8"))).toMatchObject({
      sessionToken: sessTok,
      csrfToken: csrfTok,
    });
    expect(await Bun.file(loginPath).exists()).toBe(false);
    const statusRes = await runMediaCli(["auth", "status"], {
      secretsDir,
      fetchFn,
    });
    expect(statusRes.stdout).toContain("Signed in to Media as Jerred (owner).");
  });
});

describe("runMediaCli catalog, library & requests", () => {
  it("supports search, library, two-step adopt+request, and unauth help", async () => {
    const unauthRes = await runMediaCli(["search", "Dune"], {
      secretsDir: await makeTempDir("iris-media-empty-"),
    });
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.stderr).toContain("Not signed in to Media");

    const secretsDir = await makeTempDir("iris-media-http-");
    const baseUrl = "http://media.local:8080";
    const { calls, fetchFn } = makeRecorder(mediaStubHandler);
    const opts = { baseUrl, secretsDir, fetchFn };
    await runMediaCli(["auth", "start"], opts);
    await runMediaCli(["auth", "poll"], opts);

    const searchRes = await runMediaCli(
      ["search", "Dune", "--page", "2"],
      opts,
    );
    expect(searchRes.stdout).toContain(
      "[movie] tmdb:438631 — Dune (2021) (available)",
    );
    expect(calls[2]?.headers.get("cookie")).toBe("media-session=sess-abc");

    const libRes = await runMediaCli(
      "library -q Dune --kind movie --sort added --availability available --limit 5".split(
        " ",
      ),
      opts,
    );
    expect(libRes.stdout).toContain(
      "[movie] Dune (2021) — available (policy: keep, id: m1)",
    );

    const reqRes = await runMediaCli(
      "request series 1399 --keep --future-only --include-specials".split(" "),
      opts,
    );
    expect(reqRes.stdout).toContain("media-adopted-99");
    expect(calls[4]?.url).toBe(`${baseUrl}/api/v1/catalog/adopt`);
    expect(calls[4]?.headers.get("x-csrf-token")).toBe("csrf-xyz");
    expect(calls[5]?.url).toBe(`${baseUrl}/api/v1/requests`);
    expect(calls[5]?.headers.get("origin")).toBe(baseUrl);
    expect(calls[5]?.headers.get("idempotency-key")).toMatch(
      /^[0-9a-f-]{36}$/u,
    );
    expect(parseJson(calls[5]?.body)).toEqual({
      mediaId: "media-adopted-99",
      keepingPolicy: "keep",
      includeFutureEpisodes: true,
      onlyNewEpisodes: true,
      includeSpecials: true,
    });
  });
});

describe("defaultHostCliExecutor routing", () => {
  it("dispatches feeds and media tools directly", async () => {
    const dir = await makeTempDir("iris-broker-mf-");
    const { fetchFn } = makeRecorder(() => trpcOk(SAMPLE_FEEDS_SUMMARY));
    const opts = {
      irisHome: dir,
      secretsDir: path.join(dir, "secrets"),
      fetchFn,
    };
    const feedsRes = await defaultHostCliExecutor(
      {
        action: "host_cli",
        sessionId: "home",
        idempotencyKey: "mf-1",
        tool: "feeds",
        args: ["summary"],
      },
      dir,
      opts,
    );
    expect(feedsRes.ok).toBe(true);
    expect(feedsRes.stdout).toContain("unread=12");
    const mediaRes = await defaultHostCliExecutor(
      {
        action: "host_cli",
        sessionId: "home",
        idempotencyKey: "mf-2",
        tool: "media",
        args: ["auth", "status"],
      },
      dir,
      opts,
    );
    expect(mediaRes.ok).toBe(false);
    expect(mediaRes.stderr).toContain("Not signed in to Media");
  });
});
