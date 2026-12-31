import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import {
  SESSION_COOKIE,
  SESSION_OPTIONS,
  SESSION_TTL_SECONDS,
  readLogin,
  sessionToken,
} from "./auth.ts";
import type { Proof } from "./identity.ts";
import type { AccountStore } from "./store.ts";

/**
 * Answers a request that nobody opened as a page, before it uses anything up.
 * A sibling site can load a link as an image, and the browser then sends this
 * site's cookies. Older browsers do not say, so they are let through.
 */
export function notOpened(c: Context): Response | null {
  if (c.req.header("Sec-Purpose")?.includes("prefetch") === true)
    return c.body(null, 204);
  const destination = c.req.header("Sec-Fetch-Dest");
  return destination === undefined || destination === "document"
    ? null
    : c.text("Open this link in its own tab.", 403);
}

type LoginOptions = {
  store: AccountStore;
  loginKey: Uint8Array;
  origin: string;
  now: () => number;
  /** The built settings page, or null if there is no build. */
  settingsPage: () => Promise<string | null>;
  /** This browser's session, unless its sign-in method is switched off. */
  sessionOf: (c: Context) => Promise<string | undefined>;
};

/** Signing in with a link from the game. */
export function addLoginRoutes(app: Hono, options: LoginOptions): void {
  const { store, loginKey, origin, now, settingsPage, sessionOf } = options;

  app.get("/login", async (c) => {
    const refusal = notOpened(c);
    if (refusal !== null) return refusal;
    const link = c.req.query("t");
    const proof = proofIn(link);
    const switching =
      proof === null ? null : store.switching(proof, await sessionOf(c), now());
    if (link === undefined || switching === null) return signIn(c, proof);
    const page = await settingsPage();
    return page === null
      ? c.text("Settings build unavailable", 503)
      : c.html(switchPage(link, switching, stylesheetOf(page)));
  });

  // The answer to `switchPage`. The origin shows that it was asked here.
  app.post("/login", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    if (c.req.header("Origin") !== origin) return c.text("Forbidden", 403);
    return signIn(c, proofIn(await linkInForm(c)));
  });

  function proofIn(link: string | undefined): Proof | null {
    const claims = readLogin(link, loginKey, now());
    return claims === null
      ? null
      : {
          nonce: claims.nonce,
          issuedAt: claims.issuedAt,
          expiresAt: claims.expiresAt,
          identity: {
            kind: "minecraft",
            subject: claims.playerId.toLowerCase(),
          },
        };
  }

  function signIn(c: Context, proof: Proof | null): Response {
    const token = sessionToken();
    const replaces = getCookie(c, SESSION_COOKIE);
    if (proof === null || !store.consume(proof, token, now(), replaces))
      return c.redirect("/settings?login=expired", 303);
    setCookie(c, SESSION_COOKIE, token, {
      ...SESSION_OPTIONS,
      maxAge: SESSION_TTL_SECONDS.minecraft,
    });
    return c.redirect("/settings", 303);
  }
}

/** Anyone can send a form that does not parse, so that is just a missing link. */
async function linkInForm(c: Context): Promise<string | undefined> {
  try {
    const { t: link } = await c.req.parseBody();
    return typeof link === "string" ? link : undefined;
  } catch {
    return undefined;
  }
}

/** The built settings page's stylesheet, whose name changes with its content. */
function stylesheetOf(settingsPage: string): string {
  const href = /<link rel="stylesheet"[^>]* href="(?<href>[^"]+)"/u.exec(
    settingsPage,
  )?.groups?.["href"];
  if (href === undefined)
    throw new Error("The settings page links no stylesheet");
  return href;
}

/** It loads no script, because its address holds a link that still works. */
function switchPage(
  link: string,
  { from, to }: { from: string | null; to: string },
  stylesheet: string,
) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Switch account | The Storm</title>
        <link rel="stylesheet" href="${stylesheet}" />
      </head>
      <body>
        <header class="masthead">
          <a href="https://ts-mc.net/">The Storm</a>
        </header>
        <main>
          <h1>Sign in as ${to}?</h1>
          <div class="notice">
            <p>
              You are signed in
              ${from === null ? "to another account" : `as ${from}`}. This link
              signs you in as ${to} instead.
            </p>
            <p>
              If you did not ask for this link in Minecraft, do not continue.
            </p>
          </div>
          <div class="choices">
            <form method="post" action="/login">
              <input type="hidden" name="t" value="${link}" />
              <button type="submit">Sign in as ${to}</button>
            </form>
            <form action="/settings">
              <button type="submit" class="quiet">
                ${from === null ? "Stay signed in" : `Stay signed in as ${from}`}
              </button>
            </form>
          </div>
        </main>
      </body>
    </html>`;
}
