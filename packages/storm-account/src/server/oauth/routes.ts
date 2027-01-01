import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { constantTimeEqual } from "@shepherdjerred/console-server";
import { z } from "zod";
import {
  SESSION_COOKIE,
  sessionHash,
  setPrivate,
} from "#account/server/auth.ts";
import {
  CHANGE_COOKIE,
  holderOf,
  type Connections,
} from "#account/server/connections.ts";
import type { FreshSession, Session } from "#account/server/sessions.ts";
import { notOpened } from "#account/server/login.ts";
import type { Shell } from "#account/server/pages.ts";
import type { AccountStore } from "#account/server/store.ts";
import { Throttle } from "#account/server/throttle.ts";
import type { Forum } from "#account/server/trips/forum.ts";
import type { ReportOutcome } from "./forum-links.ts";
import { GRANT_SECONDS, Grants } from "./grants.ts";
import {
  badRequestPage,
  continuePage,
  provePage,
  signInFirstPage,
} from "./pages.ts";

const CLIENT_ID = "storm-forum";
const DESTINATION = "/connected_account.php";
const small = bodyLimit({ maxSize: 8 * 1024 });

export type LinkOutcome = ReportOutcome | "invalid" | "limited";

type OAuthOptions = {
  store: AccountStore;
  forum: Forum;
  connections: Connections;
  clientSecret: string;
  /** Whether forum sign-in is on. While it is off, no route exists. */
  enabled: () => Promise<boolean>;
  origin: string;
  now: () => number;
  shellFor: (c: Context) => Promise<Shell | null>;
  sessionOf: (c: Context) => Promise<string | undefined>;
  countLink?: (outcome: LinkOutcome) => void;
};

/**
 * Signing in to the forum with a Storm account. This is OAuth2 for one client,
 * with fixed addresses and no refresh tokens. The forum must already know which
 * browser it sent here, which its `state` shows, so PKCE is checked but optional.
 */
export function addOAuthRoutes(app: Hono, options: OAuthOptions): void {
  const { store, forum, connections, clientSecret, enabled, origin, now } =
    options;
  const grants = new Grants();
  const redirectUri = `${forum.origin}${DESTINATION}`;
  /**
   * For each ID, because the forum reports before every sign-in with a link. One
   * limit for all would let one member stop the others. Only signed reports count.
   */
  const reports = new Throttle({ burst: 30, seconds: 1, maxCallers: 10_000 });

  const Request = z.object({
    response_type: z.literal("code"),
    client_id: z.literal(CLIENT_ID),
    redirect_uri: z.literal(redirectUri),
    state: z.string().regex(/^[\u{21}-\u{7E}]{32,512}$/u),
    code_challenge: z
      .string()
      .regex(/^[\w-]{43}$/u)
      .optional(),
    code_challenge_method: z.literal("S256").optional(),
  });
  /** The request, if it is exactly the forum's. */
  const requestIn = (fields: unknown) => {
    const { data } = Request.safeParse(fields);
    return data !== undefined &&
      (data.code_challenge === undefined) ===
        (data.code_challenge_method === undefined)
      ? data
      : null;
  };

  // First, so that the routes look missing in every way while this is off.
  app.use("/oauth/*", async (c, next) =>
    (await enabled()) ? next() : c.notFound(),
  );
  /** Shows the question for the account this browser is signed in to now. */
  const ask = async (c: Context, sent: unknown) => {
    const request = requestIn(sent);
    const signInKinds = await connections.signInKinds();
    const session = await options.sessionOf(c);
    const shell = await options.shellFor(c);
    if (shell === null) return c.text("Settings build unavailable", 503);
    if (request === null) return c.html(badRequestPage(shell), 400);
    const again = addressOf(request);
    const current = store.session(session, now());
    // The forum's own word must not be enough to sign in to the forum.
    if (
      session === undefined ||
      current === null ||
      current.source.kind === "forum"
    )
      return c.html(
        signInFirstPage(shell, { usedForum: current !== null, again }),
      );
    const account = store.accounts.namesFor(current);
    const fields = { ...textsIn(request), shown: shownAs(session) };
    const holder = { ...holderOf(c), session };
    return c.html(
      hasForumUser(store, current) ||
        store.pendingChanges.readyForForum(holder, signInKinds, now()) !== null
        ? continuePage(shell, { account, fields })
        : provePage(shell, { account, fields, again }),
    );
  };

  app.get("/oauth/authorize", async (c) => {
    const refusal = notOpened(c);
    return refusal ?? ask(c, c.req.query());
  });

  /** What a form of ours asks for, if it is about the account that it showed. */
  const answerIn = async (c: Context, fields: Fields) => {
    const request = requestIn(fields);
    const session = await options.sessionOf(c);
    const current = store.session(session, now());
    // Another tab may have signed in to another account since it was shown.
    return request === null ||
      session === undefined ||
      current === null ||
      current.source.kind === "forum" ||
      fields["shown"] !== shownAs(session)
      ? null
      : { request, session, current };
  };

  // Opens the same change as connecting a forum user from our own page does, so
  // the same links and codes from the game, and Discord, can prove the account.
  app.post("/oauth/authorize/prove", small, async (c) => {
    if (c.req.header("Origin") !== origin) return c.text("Forbidden", 403);
    const fields = await formIn(c);
    const request = requestIn(fields);
    if (request === null) return ask(c, fields);
    const signInKinds = await connections.signInKinds();
    const answer = await answerIn(c, fields);
    const shell = await options.shellFor(c);
    const cookies = { ...holderOf(c), session: answer?.session };
    // The usual page decides what to show. Only its form may lead to the forum.
    // Starting again would throw a proof away that is ready.
    if (
      answer === null ||
      shell === null ||
      hasForumUser(store, answer.current) ||
      store.pendingChanges.readyForForum(cookies, signInKinds, now()) !== null
    )
      return c.redirect(addressOf(request), 303);
    const { current } = answer;
    const headers = new Headers();
    await connections.start({ cookies, headers }, "link", "forum");
    sendCookies(c, headers);
    return c.html(
      provePage(shell, {
        account: store.accounts.namesFor(current),
        fields: null,
        again: addressOf(request),
      }),
    );
  });

  app.post("/oauth/authorize", small, async (c) => {
    if (c.req.header("Origin") !== origin) return c.text("Forbidden", 403);
    const fields = await formIn(c);
    const signInKinds = await connections.signInKinds();
    const answer = await answerIn(c, fields);
    if (answer === null) return ask(c, fields);
    const { request, current } = answer;
    // Nothing may wait from here on, or the account could change in between.
    const mayLink = !hasForumUser(store, current);
    const cookies = { ...holderOf(c), session: answer.session };
    const session = mayLink
      ? renewed(
          c,
          store.pendingChanges.takeForForum(cookies, signInKinds, now()),
          now(),
        )
      : answer.session;
    if (session === null) return ask(c, fields);
    const code = grants.issue(
      {
        session,
        accountId: current.accountId,
        mayLink,
        redirectUri,
        challenge: request.code_challenge,
      },
      now(),
    );
    const back = new URL(redirectUri);
    back.search = new URLSearchParams({
      code,
      state: request.state,
    }).toString();
    return c.redirect(back.href, 303);
  });

  app.post("/oauth/token", small, async (c) => {
    const form = await formIn(c);
    // The client comes first, so nobody else can use a code up.
    if (
      form["client_id"] !== CLIENT_ID ||
      !constantTimeEqual(form["client_secret"] ?? "", clientSecret)
    )
      return c.json({ error: "invalid_client" }, 401);
    if (form["grant_type"] !== "authorization_code")
      return c.json({ error: "unsupported_grant_type" }, 400);
    const verifier = form["code_verifier"];
    const token = grants.exchange(
      form["code"] ?? "",
      {
        redirectUri: form["redirect_uri"] ?? "",
        ...(verifier === undefined ? {} : { verifier }),
      },
      now(),
    );
    return token === null
      ? c.json({ error: "invalid_grant" }, 400)
      : c.json({
          access_token: token,
          token_type: "Bearer",
          expires_in: GRANT_SECONDS,
        });
  });

  app.get("/oauth/userinfo", (c) => {
    const token = tokenIn(c);
    const grant = token === undefined ? null : grants.read(token, now());
    // A sign-out, an unlink or a merge since then ends the session, and with it
    // what the forum may still learn.
    const current = store.session(grant?.session, now());
    const info =
      current === null ? null : infoFor(store, current.accountId, now());
    // Without a forum user the trip needs its own proof. It has none if the forum
    // user left since, and must not borrow one from another trip.
    const unproven = info?.forum_user_id === null && grant?.mayLink !== true;
    if (
      grant === null ||
      info === null ||
      unproven ||
      !grants.fixSubject(grant, info.sub)
    ) {
      c.header("WWW-Authenticate", "Bearer");
      return c.json({ error: "invalid_token" }, 401);
    }
    if (info.forum_user_id === null)
      store.forumLinks.permit(info.sub, grant.session, now());
    return c.json(info);
  });

  app.post("/oauth/forum-link", small, async (c) => {
    const form = await formIn(c);
    const outcome = receive(form["report"]);
    options.countLink?.(outcome);
    if (outcome === "linked" || outcome === "already-linked")
      return c.body(null, 204);
    // Without an ID of anyone, and never what was sent.
    console.warn(`Storm Account refused a forum link: ${outcome}`);
    return c.json(
      { error: outcome },
      outcome === "invalid" ? 400 : outcome === "limited" ? 429 : 409,
    );
  });

  function receive(signed: string | undefined): LinkOutcome {
    const report = forum.readReport(signed, now());
    if (report === null) return "invalid";
    if (!reports.allows(report.subject, now())) return "limited";
    reports.record(report.subject, now());
    return store.forumLinks.record(report, now());
  }
}

/** Stands for the account a page showed, so the answer is about that one. */
function shownAs(session: string): string {
  return sessionHash(`${SESSION_COOKIE}:${session}`);
}

/** Where this same request starts again. */
function addressOf(request: object): string {
  return `/oauth/authorize?${new URLSearchParams(textsIn(request)).toString()}`;
}

function hasForumUser(store: AccountStore, { accountId }: Session): boolean {
  return store.accounts
    .identities(accountId)
    .some(({ kind }) => kind === "forum");
}

/** All that the forum learns about an account. Nothing in it is from Discord. */
function infoFor(store: AccountStore, accountId: string, now: number) {
  const held = store.accounts.identities(accountId);
  const player = held.find(({ kind }) => kind === "minecraft");
  const member = held.find(({ kind }) => kind === "forum");
  return {
    sub: store.forumLinks.subjectOf(accountId, now),
    username:
      player === undefined
        ? null
        : (store.snapshot(player.subject)?.playerName ?? null),
    forum_user_id: member === undefined ? null : Number(member.subject),
  };
}

/** Gives the browser its new session, and returns the token. */
function renewed(
  c: Context,
  session: FreshSession | null,
  now: number,
): string | null {
  if (session === null) return null;
  const { token, expiresAt } = session;
  const headers = new Headers();
  setPrivate(headers, CHANGE_COOKIE, "", 0);
  setPrivate(headers, SESSION_COOKIE, token, expiresAt - now);
  sendCookies(c, headers);
  return token;
}

function sendCookies(c: Context, headers: Headers): void {
  for (const cookie of headers.getSetCookie())
    c.header("Set-Cookie", cookie, { append: true });
}

/** The token that the forum's server sent. */
function tokenIn(c: Context): string | undefined {
  const header = c.req.header("Authorization") ?? "";
  return /^Bearer ([\w-]{43})$/iu.exec(header)?.[1];
}

type Fields = Record<string, string>;

/** The fields that were sent. Optional ones may be missing. */
function textsIn(request: object): Fields {
  return z.record(z.string(), z.string()).parse(request);
}

/** A form's text fields. Anyone can send one that does not parse. */
async function formIn(c: Context): Promise<Fields> {
  try {
    const form = await c.req.parseBody();
    return z.record(z.string(), z.string()).safeParse(form).data ?? {};
  } catch {
    return {};
  }
}
