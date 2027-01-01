/**
 * Runs this site beside a local forum, with made-up players and nothing stored.
 * Forum sign-in is on, whatever the flags say. For tests only.
 *
 * `/fixture/sign-in?player=1` signs the browser in as made-up player 1. Any
 * number up to 999 works, and each is an account of its own. `/fixture/connect`
 * proves that player. Discord is a page here with made-up users to choose from.
 */
import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import { Hono } from "hono";
import { html } from "hono/html";
import { z } from "zod";
import { nowSeconds } from "#account/server/auth.ts";
import { ChangeQueue } from "#account/server/change-queue.ts";
import { Codes } from "#account/server/codes/codes.ts";
import { publicApp } from "#account/server/public.ts";
import { AccountStore } from "#account/server/store.ts";
import {
  Discord,
  DISCORD_CALLBACK_PATH,
  DISCORD_ISSUER,
} from "#account/server/trips/discord.ts";
import { Forum } from "#account/server/trips/forum.ts";

const env = z
  .object({
    PORT: z.coerce.number().int().default(18_797),
    STORM_ACCOUNT_PUBLIC_ORIGIN: z.url().default("http://127.0.0.1:18797"),
    STORM_ACCOUNT_FORUM_ORIGIN: z.url().default("http://127.0.0.1:18796"),
    STORM_ACCOUNT_FORUM_PASS_KEY: z.string().min(32),
    STORM_ACCOUNT_FORUM_CLIENT_SECRET: z.string().min(32),
  })
  .parse(Bun.env);
const origin = env.STORM_ACCOUNT_PUBLIC_ORIGIN;
const loginKey = randomBytes(32);
const on = () => Promise.resolve(true);
const store = new AccountStore(":memory:");

/** What Discord would answer. The code and the token are the user's number. */
function discordAnswer({ body, headers }: RequestInit): Response {
  if (body instanceof URLSearchParams)
    return Response.json({
      access_token: body.get("code"),
      token_type: "Bearer",
    });
  const user = new Headers(headers).get("authorization")?.slice(-1);
  return Response.json({
    id: `10000000000000000${user ?? ""}`,
    username: `made_up_${user ?? ""}`,
  });
}

const site = publicApp({
  queue: new ChangeQueue(store),
  loginKey,
  origin,
  clientRoot: path.resolve(import.meta.dir, "../dist/client"),
  enabled: on,
  redesigned: on,
  codes: new Codes({
    store,
    linkKey: loginKey,
    enabled: { "sign-in": on, connect: on },
    now: nowSeconds,
  }),
  forumClientSecret: env.STORM_ACCOUNT_FORUM_CLIENT_SECRET,
  connections: {
    enabled: on,
    discord: new Discord({
      secret: "unused",
      origin,
      request: (_url, init) => Promise.resolve(discordAnswer(init)),
    }),
    report: (error) => {
      console.error(error);
    },
    forum: {
      enabled: on,
      site: new Forum({
        passKey: env.STORM_ACCOUNT_FORUM_PASS_KEY,
        origin: env.STORM_ACCOUNT_FORUM_ORIGIN,
        accountOrigin: origin,
      }),
    },
  },
});

/** A link as the game makes it, for made-up player `number`. */
function gameLink(number: string, to: "/login" | "/connect"): string {
  const playerId = `00000000-0000-4000-8000-${number.padStart(12, "0")}`;
  store.replaceSnapshot(playerId, {
    version: 1,
    playerName: `MadeUp${number}`,
    settings: {},
  });
  const now = nowSeconds();
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      ...(to === "/connect" ? { purpose: "connect" } : {}),
      playerId,
      nonce: crypto.randomUUID(),
      issuedAt: now,
      expiresAt: now + 600,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", loginKey)
    .update(payload)
    .digest("base64url");
  return `${to}?t=${payload}.${signature}`;
}

const app = new Hono();
app.get("/fixture/:step{sign-in|connect}", (c) => {
  const player = z
    .string()
    .regex(/^[1-9]\d{0,2}$/u)
    .parse(c.req.query("player"));
  return c.redirect(
    gameLink(player, c.req.param("step") === "connect" ? "/connect" : "/login"),
    303,
  );
});
app.get("/fixture/discord", (c) => {
  const links = [1, 2, 3].map((user) => {
    const query = new URLSearchParams({
      code: String(user),
      state: c.req.query("state") ?? "",
      iss: DISCORD_ISSUER,
    });
    return html`<p>
      <a href="${DISCORD_CALLBACK_PATH}?${query.toString()}"
        >Continue as made_up_${user}</a
      >
    </p>`;
  });
  return c.html(
    html`<h1>Not Discord: a stand-in</h1>
      ${links}`,
  );
});
// Browsers must not go to the real Discord.
app.use("/api/trpc/*", async (c, next) => {
  await next();
  const body = await c.res.text();
  c.res = new Response(
    body.replace(
      "https://discord.com/oauth2/authorize",
      `${origin}/fixture/discord`,
    ),
    c.res,
  );
});
app.route("/", site);

// The forum's container reaches this through a forwarded port.
Bun.serve({ hostname: "0.0.0.0", port: env.PORT, fetch: app.fetch });
console.warn(`Local Storm Account for ${origin} on port ${String(env.PORT)}`);
