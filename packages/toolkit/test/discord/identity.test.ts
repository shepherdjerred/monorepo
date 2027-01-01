import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { requiredCredentialsFor } from "#lib/credential-commands.ts";
import { discordDaemonEnvironment } from "#lib/discord/auth.ts";
import { type DaemonContext, routeRequest } from "#lib/discord/handlers.ts";
import {
  missingIdentityTokenError,
  namedIdentityFromArgs,
  parseIdentityTarget,
  type NamedIdentity,
} from "#lib/discord/identity.ts";
import {
  DmsResponseSchema,
  SavedResponseSchema,
  SearchResponseSchema,
  discordDaemonPaths,
} from "#lib/discord/ipc.ts";
import { ToolkitDiscordUserClient } from "#lib/discord/user-client.ts";

const ALL_TOKENS = {
  PATH: "/bin",
  DISCORD_BOT_TOKEN: "fixture-bot",
  DISCORD_USER_TOKEN: "fixture-user",
  DISCORD_STORM_BOT_TOKEN: "fixture-storm",
  DISCORD_ME_USER_TOKEN: "fixture-me",
};

const RAW_MESSAGE = {
  id: "900",
  channel_id: "700",
  author: { id: "42", username: "example" },
  content: "synthetic message",
  timestamp: "2026-06-12T00:00:00.000Z",
};

function daemonContext(clients: {
  identity?: NamedIdentity;
  user?: unknown;
  bot?: unknown;
}): DaemonContext {
  const ctx: DaemonContext = {
    bot: null,
    user: null,
    voice: null,
    startedAt: "2026-06-12T00:00:00.000Z",
    ttlSeconds: 3600,
    lastActivity: 0,
  };
  return Object.assign(ctx, clients);
}

function call(ctx: DaemonContext, route: string, body?: unknown) {
  const url = new URL(`http://daemon${route}`);
  return routeRequest(
    ctx,
    url,
    new Request(url.href, {
      method: body === undefined ? "GET" : "POST",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

describe("named Discord identities", () => {
  test("gives each daemon only its own token and socket", () => {
    const mode = { passwordLogin: false, userOnly: false };
    expect(
      discordDaemonEnvironment(ALL_TOKENS, { ...mode, identity: "storm" }),
    ).toEqual({ PATH: "/bin", DISCORD_STORM_BOT_TOKEN: "fixture-storm" });
    expect(
      discordDaemonEnvironment(ALL_TOKENS, { ...mode, identity: "me" }),
    ).toEqual({ PATH: "/bin", DISCORD_ME_USER_TOKEN: "fixture-me" });
    expect(discordDaemonEnvironment(ALL_TOKENS, mode)).toEqual({
      PATH: "/bin",
      DISCORD_BOT_TOKEN: "fixture-bot",
      DISCORD_USER_TOKEN: "fixture-user",
    });
    expect(() =>
      discordDaemonEnvironment({}, { ...mode, userOnly: true, identity: "me" }),
    ).toThrow("its own token");
    const sockets = [undefined, "storm" as const, "me" as const].map(
      (identity) => discordDaemonPaths(identity).socket,
    );
    expect(new Set(sockets).size).toBe(3);
  });

  test("selects a daemon by name and keeps bot and user on the default one", () => {
    expect(parseIdentityTarget("storm")).toEqual({
      identity: "storm",
      as: "bot",
    });
    expect(parseIdentityTarget("me")).toEqual({ identity: "me", as: "user" });
    expect(parseIdentityTarget("user")).toEqual({
      identity: undefined,
      as: "user",
    });
    expect(() => parseIdentityTarget("other")).toThrow("--as must be");
    expect(namedIdentityFromArgs(["send", "1", "--", "--as", "me"])).toBe(
      undefined,
    );
  });

  test("never resolves the default tokens for a named identity", () => {
    expect(
      requiredCredentialsFor("discord", "read", {}, ["read", "1", "--as=me"]),
    ).toEqual([]);
    expect(
      requiredCredentialsFor("discord", "read", {}, ["read", "1"]),
    ).toEqual(["DISCORD_BOT_TOKEN", "DISCORD_USER_TOKEN"]);
  });

  test("the me daemon opens a DM and the default user session does not", async () => {
    const user = {
      fetchChannel: vi.fn().mockResolvedValue({ id: "700", type: 1 }),
      fetchMessages: vi.fn().mockResolvedValue([]),
    };
    const body = { channelId: "700", limit: 5 };
    const own = await call(
      daemonContext({ identity: "me", user }),
      "/read",
      body,
    );
    expect(own.status).toBe(200);
    const other = await call(daemonContext({ user }), "/read", body);
    expect(other.status).toBe(400);
  });
});

describe("missing named identity token", () => {
  test("is one line that names the identity and the enrollment", () => {
    const error = missingIdentityTokenError(
      "me",
      new Error(
        "toolkit: DISCORD_ME_USER_TOKEN is not set.\n  Enroll it with: x",
      ),
    );
    expect(error.message).toBe(
      `toolkit: Discord identity "me" (Jerred's own account) has no usable token: DISCORD_ME_USER_TOKEN is not set. Enroll it with: x`,
    );
  });

  test("reaches the terminal without bundled source lines", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "toolkit-discord-none-"));
    try {
      // Point every token at an absent item so a real one is never found.
      await mkdir(path.join(home, ".toolkit"));
      await writeFile(
        path.join(home, ".toolkit", "config.toml"),
        [
          "[credentials]",
          ...["BOT", "USER", "ME_USER"].map(
            (name) => `DISCORD_${name}_TOKEN = "keychain:absent"`,
          ),
        ].join("\n"),
      );
      for (const args of [
        ["dms", "--as", "me"],
        ["daemon", "start"],
      ]) {
        const child = Bun.spawn(
          [
            process.execPath,
            path.join(import.meta.dir, "../../src/index.ts"),
            "discord",
            ...args,
          ],
          {
            env: {
              PATH: "/usr/bin:/bin",
              HOME: home,
              TOOLKIT_DISCORD_DIR: home,
              TOOLKIT_GUI_SESSION_DELEGATED: "1",
            },
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          },
        );
        const [stderr, code] = await Promise.all([
          new Response(child.stderr).text(),
          child.exited,
        ]);
        expect(code).toBe(1);
        expect(stderr).not.toMatch(/^\s*\d+ \|/mu);
        expect(stderr.trim().split("\n")).toHaveLength(1);
        expect(stderr).toMatch(/^toolkit: .*Discord identit.*no usable token/u);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("Discord lookups", () => {
  test("lists DMs newest first", async () => {
    const restGet = vi.fn().mockResolvedValue([
      { id: "1", type: 1, last_message_id: "99", recipients: [] },
      {
        id: "2",
        type: 3,
        name: "Example group",
        last_message_id: "100",
        recipients: [{ id: "42", username: "example", discriminator: "0" }],
      },
    ]);
    const response = await call(
      daemonContext({ identity: "me", user: { restGet } }),
      "/dms",
    );
    const { dms } = DmsResponseSchema.parse(await response.json());
    expect(restGet).toHaveBeenCalledWith("/users/@me/channels");
    expect(dms.map((dm) => dm.id)).toEqual(["2", "1"]);
    expect(dms[0]).toMatchObject({ type: "GROUP_DM", name: "Example group" });
  });

  test("lists saved messages, keeping unreadable ones, and fails on a new shape", async () => {
    const restGet = vi
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            message: null,
            save_data: {
              channel_id: "700",
              message_id: "901",
              saved_at: "2026-06-12T00:00:00Z",
            },
          },
          {
            message: RAW_MESSAGE,
            save_data: {
              channel_id: "700",
              message_id: "900",
              saved_at: "2026-06-13T00:00:00Z",
              due_at: "2026-06-20T00:00:00Z",
            },
          },
        ],
      })
      .mockResolvedValueOnce({ reminders: [] });
    const ctx = daemonContext({ identity: "me", user: { restGet } });
    const response = await call(ctx, "/saved");
    const { saved } = SavedResponseSchema.parse(await response.json());
    expect(saved.map((entry) => entry.messageId)).toEqual(["900", "901"]);
    expect(saved[0]?.dueAt).toBe("2026-06-20T00:00:00Z");
    expect(saved[1]?.message).toBeNull();
    await expect(call(ctx, "/saved")).resolves.toMatchObject({ status: 500 });
  });

  test("searches a guild as the bot and waits once for the index", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ code: 110_000, retry_after: 0 })
      .mockResolvedValueOnce({ total_results: 1, messages: [[RAW_MESSAGE]] });
    const ctx = daemonContext({ identity: "storm", bot: { rest: { get } } });
    const response = await call(ctx, "/search", {
      content: "synthetic",
      guildId: "600",
      authorId: "42",
      limit: 5,
    });
    const result = SearchResponseSchema.parse(await response.json());
    expect(result.messages[0]?.content).toBe("synthetic message");
    expect(get).toHaveBeenCalledTimes(2);
    expect(String(get.mock.lastCall?.[1].query)).toBe(
      "content=synthetic&limit=5&author_id=42",
    );
    const dm = await call(ctx, "/search", {
      content: "synthetic",
      dmChannelId: "700",
      limit: 5,
    });
    expect(dm.status).toBe(400);
    await expect(call(ctx, "/dms")).resolves.toMatchObject({ status: 400 });
  });

  test("searches a DM as me and reports a long index wait", async () => {
    const restGet = vi
      .fn()
      .mockResolvedValue({ code: 110_000, retry_after: 600 });
    const response = await call(
      daemonContext({ identity: "me", user: { restGet } }),
      "/search",
      { content: "a b", dmChannelId: "700", limit: 5 },
    );
    expect(response.status).toBe(503);
    expect(restGet).toHaveBeenCalledExactlyOnceWith(
      "/channels/700/messages/search?content=a+b&limit=5",
    );
  });
});

describe("own-account request limits", () => {
  test("spaces requests and refuses a long Retry-After", async () => {
    // Check the waits asked for, not the time between requests: on a busy
    // machine the first request can go out late and shorten the measured gap.
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    let requests = 0;
    const client = new ToolkitDiscordUserClient(
      {
        fetchImpl: () => {
          requests += 1;
          return Promise.resolve(
            requests < 3
              ? Response.json({})
              : Response.json({ retry_after: 600 }, { status: 429 }),
          );
        },
      },
      { minIntervalMs: 60, maxRetryWaitMs: 1000 },
    );
    await Promise.all([
      client.restGet("/a", false),
      client.restGet("/b", false),
    ]);
    expect(sleep.mock.calls).toEqual([[60]]);
    await expect(client.restGet("/c", false)).rejects.toThrow("rate limited");
    // The third request waits for its slot, and is not retried.
    expect(sleep.mock.calls).toEqual([[60], [120]]);
    expect(requests).toBe(3);
    client.destroy();
  });
});
