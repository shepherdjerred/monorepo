import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_OPTIONS } from "#account/server/auth.ts";
import { CODE_TTL_SECONDS, type Codes } from "./codes.ts";
import type { Connections } from "#account/server/connections.ts";
import { signIn } from "#account/server/login.ts";
import {
  codePage,
  codeQuestion,
  formField,
  type Shell,
} from "#account/server/pages.ts";
import type { AccountStore } from "#account/server/store.ts";
import { networksOf } from "#account/server/throttle.ts";

const QUESTION_COOKIE = "__Host-storm-code";

const STATUS = { wrong: 400, limited: 429 } as const;

type CodeRouteOptions = {
  store: AccountStore;
  codes: Codes;
  connections: Connections;
  origin: string;
  now: () => number;
  shellFor: (c: Context) => Promise<Shell | null>;
  sessionOf: (c: Context) => Promise<string | undefined>;
};

const unbuilt = (c: Context) => c.text("Settings build unavailable", 503);

/** Typing a code from the game, for players who cannot open a link there. */
export function addCodeRoutes(app: Hono, options: CodeRouteOptions): void {
  const { store, codes, connections, origin, now, shellFor, sessionOf } =
    options;

  // First, so that the route looks missing in every way while this is off.
  app.use("/connect/code", async (c, next) =>
    (await connections.enabled()) ? next() : c.notFound(),
  );

  // The same check as for a link's answer: the form was sent from this site.
  app.on(
    "POST",
    ["/code", "/code/confirm", "/code/cancel", "/connect/code"],
    async (c, next) =>
      c.req.header("Origin") === origin ? next() : c.text("Forbidden", 403),
  );
  const small = bodyLimit({ maxSize: 16 * 1024 });

  for (const path of ["/code", "/connect/code"] as const)
    app.get(path, async (c) => {
      const shell = await shellFor(c);
      return shell === null ? unbuilt(c) : c.html(codePage(shell, path));
    });

  app.post("/code", small, async (c) => {
    // Everything slow comes first. Nothing may wait once the code is used up.
    const typed = (await formField(c, "code")) ?? "";
    const session = await sessionOf(c);
    const shell = await shellFor(c);
    if (shell === null) return unbuilt(c);
    const used = codes.use("sign-in", typed, networksOf(c));
    if (used.status !== "right")
      return c.html(codePage(shell, "/code", used.status), STATUS[used.status]);
    setCookie(c, QUESTION_COOKIE, codes.ask(used.proof), {
      ...SESSION_OPTIONS,
      maxAge: CODE_TTL_SECONDS,
    });
    const player = store.playerForSession(session, now());
    const other =
      store.session(session, now()) === null ? null : "to another account";
    return c.html(
      codeQuestion(shell, {
        to: store.playerName(used.proof.identity.subject),
        from: player === null ? other : `as ${store.playerName(player)}`,
      }),
    );
  });

  app.post("/code/confirm", small, (c) => {
    const proof = codes.answer(getCookie(c, QUESTION_COOKIE));
    deleteCookie(c, QUESTION_COOKIE, SESSION_OPTIONS);
    return signIn(c, store, proof, now());
  });

  app.post("/code/cancel", small, (c) => {
    codes.answer(getCookie(c, QUESTION_COOKIE));
    deleteCookie(c, QUESTION_COOKIE, SESSION_OPTIONS);
    return c.redirect("/settings", 303);
  });

  app.post("/connect/code", small, async (c) => {
    const typed = (await formField(c, "code")) ?? "";
    const shell = await shellFor(c);
    // Again, because the sender decides how long the form takes to arrive.
    if (!(await connections.enabled())) return c.notFound();
    if (shell === null) return unbuilt(c);
    const result = connections.proveWithCode(c, codes, typed);
    return "to" in result
      ? c.redirect(result.to, 303)
      : c.html(
          codePage(shell, "/connect/code", result.trouble),
          STATUS[result.trouble],
        );
  });
}
