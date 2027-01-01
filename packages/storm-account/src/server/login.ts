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
import { formField, type Shell } from "./pages.ts";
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
  /** The frame for a page in the site's look, or null if there is no build. */
  shellFor: (c: Context) => Promise<Shell | null>;
  /** This browser's session, unless its sign-in method is switched off. */
  sessionOf: (c: Context) => Promise<string | undefined>;
};

/** Signing in with a link from the game. */
export function addLoginRoutes(app: Hono, options: LoginOptions): void {
  const { store, loginKey, origin, now, shellFor, sessionOf } = options;

  app.get("/login", async (c) => {
    const refusal = notOpened(c);
    if (refusal !== null) return refusal;
    const link = c.req.query("t");
    const proof = proofIn(link);
    const switching =
      proof === null ? null : store.switching(proof, await sessionOf(c), now());
    if (link === undefined || switching === null)
      return signIn(c, store, proof, now());
    const shell = await shellFor(c);
    return shell === null
      ? c.text("Settings build unavailable", 503)
      : c.html(switchPage(shell, link, switching));
  });

  // The answer to `switchPage`. The origin shows that it was asked here.
  app.post("/login", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    if (c.req.header("Origin") !== origin) return c.text("Forbidden", 403);
    const proof = proofIn(await formField(c, "t"));
    return signIn(c, store, proof, now());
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
}

/** Starts a session and ends the one this browser had. */
export function signIn(
  c: Context,
  store: AccountStore,
  proof: Proof | null,
  now: number,
): Response {
  const token = sessionToken();
  const replaces = getCookie(c, SESSION_COOKIE);
  if (proof === null || !store.consume(proof, token, now, replaces))
    return c.redirect("/settings?login=expired", 303);
  setCookie(c, SESSION_COOKIE, token, {
    ...SESSION_OPTIONS,
    maxAge: SESSION_TTL_SECONDS.minecraft,
  });
  return c.redirect("/settings", 303);
}

/** It loads no script, because its address holds a link that still works. */
function switchPage(
  shell: Shell,
  link: string,
  { from, to }: { from: string | null; to: string },
) {
  return shell({
    title: "Switch account",
    body: html`<h1>Sign in as ${to}?</h1>
      <div class="notice">
        <p>
          You are signed in
          ${from === null ? "to another account" : `as ${from}`}. This link
          signs you in as ${to} instead.
        </p>
        <p>If you did not ask for this link in Minecraft, do not continue.</p>
      </div>
      <div class="choices">
        <form method="post" action="/login">
          <input type="hidden" name="t" value="${link}" />
          <button type="submit" class="accountButton accountPrimary">
            Sign in as ${to}
          </button>
        </form>
        <form action="/settings">
          <button type="submit" class="quiet accountButton">
            ${from === null ? "Stay signed in" : `Stay signed in as ${from}`}
          </button>
        </form>
      </div>`,
  });
}
