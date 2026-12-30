import { expect, it, vi } from "vitest";
import { DiscordRateLimitError } from "@shepherdjerred/discord-user-gateway/rest";
import {
  DEFAULT_GATEWAY_URL,
  GATEWAY_OPCODES,
  WS_READY_STATE_OPEN,
  type GatewaySocketLike,
} from "@shepherdjerred/discord-user-gateway/protocol";
import { z } from "zod";
import { routeRequest, type DaemonContext } from "#lib/discord/handlers.ts";
import { createDiscordUserClient } from "#lib/discord/serve.ts";
import { ApplicationCommandIndex } from "#lib/discord/application-commands.ts";
import {
  DiscordCooldownError,
  throwDiscordWriteError,
} from "#lib/discord/cooldown.ts";

const messagePath = "/channels/123/messages";

function rateLimit(path = messagePath, timeout = 100) {
  return new DiscordRateLimitError({
    message: "rate limited",
    responseBody: "",
    timeout,
    method: "POST",
    path,
    route: path,
    global: false,
    limit: 1,
  });
}

async function createLoggedInClient(
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
) {
  const socket = Object.assign(new EventTarget(), {
    readyState: WS_READY_STATE_OPEN,
    send: vi.fn(),
    close: vi.fn(),
  });
  const client = createDiscordUserClient({
    gatewayUrl: DEFAULT_GATEWAY_URL,
    resolveBuildNumber: () => Promise.resolve(700_817),
    fetchImpl,
    createWebSocket: (): GatewaySocketLike => socket,
  });
  const loginPromise = client.login("offline-test-fixture");
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  socket.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({
        op: GATEWAY_OPCODES.HELLO,
        d: { heartbeat_interval: 60_000 },
      }),
    }),
  );
  socket.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({
        op: GATEWAY_OPCODES.DISPATCH,
        s: 1,
        t: "READY",
        d: {
          user: { id: "111", username: "fixture", discriminator: "0" },
          session_id: "sess-1",
          guilds: [{ id: "777", name: "Guild" }],
        },
      }),
    }),
  );
  await loginPromise;
  return client;
}

it("classifies only the gateway client's rejected matching mutation", () => {
  expect(() => throwDiscordWriteError(rateLimit(), messagePath)).toThrow(
    DiscordCooldownError,
  );
  for (const error of [
    rateLimit("/channels/other/messages"),
    rateLimit(messagePath, Number.NaN),
    rateLimit(messagePath, -1),
    new Error("HTTP 429"),
    {
      name: "DiscordRateLimitError",
      timeout: 100,
      path: messagePath,
      method: "POST",
    },
  ]) {
    try {
      throwDiscordWriteError(error, messagePath);
    } catch (error_) {
      expect(error_).toBe(error);
    }
  }
});

it("waits for a rate-limited command-index GET and retries to success", async () => {
  const commandIndexPath = "/guilds/123/application-command-index";
  const requestTimes: number[] = [];
  const fetch = vi.fn(async () => {
    requestTimes.push(Date.now());
    if (requestTimes.length === 1)
      return Response.json(
        { retry_after: 0.1 },
        {
          status: 429,
          headers: {
            "retry-after": "0.1",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-limit": "1",
          },
        },
      );
    return Response.json({ applications: [], application_commands: [] });
  });
  const client = await createLoggedInClient(fetch);
  try {
    const result = await client.restGet(commandIndexPath, false);
    expect(ApplicationCommandIndex.parse(result)).toEqual({
      applications: [],
      application_commands: [],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [initial, retry] = z
      .tuple([z.number(), z.number()])
      .parse(requestTimes);
    expect(retry - initial).toBeGreaterThanOrEqual(90);
  } finally {
    client.destroy();
  }
});

async function slashFixture(mode: "cooldown" | "fast-reply") {
  const clientHolder: {
    current?: Awaited<ReturnType<typeof createLoggedInClient>>;
  } = {};
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/channels/123")) {
      return Response.json({
        id: "123",
        guild_id: "777",
        type: 0,
        name: "general",
      });
    }
    if (url.endsWith("/interactions")) {
      if (mode === "cooldown") {
        return Response.json(
          { retry_after: 0.1 },
          {
            status: 429,
            headers: { "retry-after": "0.1", "x-ratelimit-limit": "1" },
          },
        );
      }
      const { nonce } = z
        .object({ nonce: z.string() })
        .parse(JSON.parse(z.string().parse(init?.body)));
      expect(
        clientHolder.current?.listenerCount("messageCreate"),
      ).toBeGreaterThan(0);
      clientHolder.current?.emitSyntheticMessageCreate({
        id: "1560703712056443081",
        channel_id: "123",
        nonce,
        content: "Bump done",
        author: { id: "999", username: "fixture", discriminator: "0" },
        embeds: [],
        attachments: [],
        mentions: [],
        mention_roles: [],
        mention_everyone: false,
      });
      return new Response(null, { status: 204 });
    }
    return Response.json({
      applications: [{ id: "999", name: "Bot" }],
      application_commands: [
        {
          id: "456",
          application_id: "999",
          name: "bump",
          description: "Bump",
          type: 1,
          version: "1",
          options: [],
        },
      ],
    });
  });
  const client = await createLoggedInClient(fetch);
  clientHolder.current = client;
  return { client, fetch };
}

it("owns a slash 429 instead of timing out or later retrying", async () => {
  const { client, fetch } = await slashFixture("cooldown");
  const ctx: DaemonContext = {
    bot: null,
    user: client,
    voice: null,
    startedAt: new Date().toISOString(),
    ttlSeconds: 60,
    lastActivity: Date.now(),
  };
  try {
    const url = new URL("http://offline/slash");
    const response = await routeRequest(
      ctx,
      url,
      new Request(url.toString(), {
        method: "POST",
        body: JSON.stringify({
          channelId: "123",
          botId: "999",
          command: "bump",
          args: [],
        }),
      }),
    );
    expect(response.status).toBe(429);
    const result = z
      .object({
        code: z.literal("DISCORD_COOLDOWN"),
        effect: z.literal("not-sent"),
        retryAfterMs: z.number().positive(),
      })
      .parse(await response.json());
    await Bun.sleep(result.retryAfterMs + 25);
    expect(
      fetch.mock.calls.filter(([input]) => input.endsWith("/interactions")),
    ).toHaveLength(1);
  } finally {
    client.destroy();
  }
});

it("registers the slash reply waiter before a fast accepted response", async () => {
  const { client, fetch } = await slashFixture("fast-reply");
  try {
    const reply = await client.sendSlash({
      channelId: "123",
      guildId: "777",
      botId: "999",
      command: "bump",
      args: [],
    });
    expect(reply).toMatchObject({ content: "Bump done" });
    expect(
      fetch.mock.calls.filter(([input]) => input.endsWith("/interactions")),
    ).toHaveLength(1);
    expect(client.listenerCount("messageCreate")).toBe(0);
  } finally {
    client.destroy();
  }
});

it("propagates a send 429 and never sends later after caller completion", async () => {
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/channels/123")) {
      return Response.json({
        id: "123",
        guild_id: "777",
        type: 0,
        name: "general",
      });
    }
    return Response.json(
      { retry_after: 0.2, global: false },
      {
        status: 429,
        headers: {
          "retry-after": "0.2",
          "x-ratelimit-limit": "1",
        },
      },
    );
  });
  const client = await createLoggedInClient(fetch);
  const ctx: DaemonContext = {
    bot: null,
    user: client,
    voice: null,
    startedAt: new Date().toISOString(),
    ttlSeconds: 60,
    lastActivity: Date.now(),
  };
  try {
    const url = new URL("http://offline/send");
    const response = await routeRequest(
      ctx,
      url,
      new Request(url.toString(), {
        method: "POST",
        body: JSON.stringify({
          as: "user",
          channelId: "123",
          content: "fixture",
        }),
      }),
    );
    expect(response.status).toBe(429);
    const cooldown = z
      .object({
        code: z.literal("DISCORD_COOLDOWN"),
        effect: z.literal("not-sent"),
        retryAfterMs: z.number().positive(),
        nextEligibleAt: z.iso.datetime(),
      })
      .parse(await response.json());
    expect(
      fetch.mock.calls.filter(([input]) => input.endsWith(messagePath)),
    ).toHaveLength(1);
    expect(cooldown.retryAfterMs).toBeGreaterThanOrEqual(200);
    await Bun.sleep(cooldown.retryAfterMs + 25);
    expect(
      fetch.mock.calls.filter(([input]) => input.endsWith(messagePath)),
    ).toHaveLength(1);
  } finally {
    client.destroy();
  }
});
