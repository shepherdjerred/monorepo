import { reportServerError } from "@shepherdjerred/errors-config/server";
import { TRPCError } from "@trpc/server";
import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { AccountOverview, SignOutResult } from "./account-results.ts";
import type { Attempt, Provider } from "./trips/attempts.ts";
import {
  LOGIN_TTL_SECONDS,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  privateCookie,
  readConnect,
  sessionHash,
  sessionToken,
  setPrivate,
} from "./auth.ts";
import type { Codes } from "./codes/codes.ts";
import { DISCORD_CALLBACK_PATH, type Discord } from "./trips/discord.ts";
import { FORUM_CALLBACK_PATH, type Forum } from "./trips/forum.ts";
import {
  REMOVAL_COOKIE,
  type RemovalResult,
  type RemovalView,
} from "./trips/forum-removal.ts";
import { Trips, type TripResult } from "./trips/trips.ts";
import type { IdentityKind, Proof } from "./identity.ts";
import type { SignInChange } from "./identity-events.ts";
import { notOpened } from "./login.ts";
import type {
  AttachResult,
  ConfirmResult,
  Holder,
  PendingView,
  StartResult,
} from "./pending.ts";
import type { EndReason } from "./sessions.ts";
import type { AccountStore } from "./store.ts";
import { networksOf } from "./throttle.ts";

export const CHANGE_COOKIE = "__Host-storm-change";

export type ConnectionOptions = {
  /** Whether people can use other sign-in methods. While off, no route exists. */
  enabled: () => Promise<boolean>;
  /** Null until the client secret is configured. */
  discord: Discord | null;
  /** Absent until the key the forum shares with us is configured. */
  forum?: {
    site: Forum;
    /** Whether it can be used too. Only asked while the rest is on. */
    enabled: () => Promise<boolean>;
  };
  /** Where unexpected failures go. Defaults to the error tracker. */
  report?: (error: unknown) => void;
};

/** What is switched on. `forum` is only true while `connected` is. */
export type Switches = { connected: boolean; forum: boolean };

/** One request: the cookies it brought, and the headers of its answer. */
export type Exchange = {
  cookies: Holder & { removal: string | undefined };
  headers: Headers;
};

/** Every place these routes can send the browser. None comes from the request. */
const DESTINATION = {
  "signed-in": "/settings",
  expired: "/settings?login=expired",
  cancelled: "/settings?login=cancelled",
  failed: "/settings?login=failed",
  busy: "/settings?login=busy",
  attached: "/settings?connect=confirm",
  "nothing-pending": "/settings?connect=start",
  "proof-refused": "/settings?connect=expired",
  "wrong-identity": "/settings?connect=wrong",
  "different-identity": "/settings?connect=different",
  "forum-not-enough": "/settings?connect=forum",
  "forum-removal": "/settings?connect=forum-removal",
  "forum-name": "/settings?connect=forum-name",
} as const satisfies Record<AttachResult, string> & Record<string, string>;
type Destination = keyof typeof DESTINATION;
/** Where a typed code leads, or why to ask for it again. */
type CodeDestination = { to: string } | { trouble: "wrong" | "limited" };

type Overview =
  | { signedIn: false; ended: EndReason | null }
  | ({ signedIn: true } & AccountOverview);

/** Signing in with Discord or the forum, and connecting sign-in methods. */
export class Connections {
  readonly enabled: () => Promise<boolean>;
  readonly #discord: Discord | null;
  readonly #forum: ConnectionOptions["forum"];
  readonly #store: AccountStore;
  readonly #linkKey: Uint8Array;
  readonly #now: () => number;
  readonly #trips: Trips;

  constructor(
    options: ConnectionOptions,
    {
      store,
      linkKey,
      now,
    }: { store: AccountStore; linkKey: Uint8Array; now: () => number },
  ) {
    this.enabled = options.enabled;
    this.#discord = options.discord;
    this.#forum = options.forum;
    this.#store = store;
    this.#linkKey = linkKey;
    this.#now = now;
    this.#trips = new Trips({
      discord: options.discord,
      forum: options.forum?.site,
      report: options.report ?? reportServerError,
      store,
      now,
    });
  }

  async switches(): Promise<Switches> {
    const connected = await this.enabled();
    return {
      connected,
      forum: connected && (await this.#forum?.enabled()) === true,
    };
  }

  /** The kinds that can sign in right now. */
  async signInKinds(): Promise<ReadonlySet<IdentityKind>> {
    const { connected, forum } = await this.switches();
    const kinds = new Set<IdentityKind>(["minecraft"]);
    if (connected && this.#discord !== null) kinds.add("discord");
    if (forum) kinds.add("forum");
    return kinds;
  }

  /** The account's methods, or why this browser is no longer signed in. */
  async overview({ cookies }: Exchange): Promise<Overview> {
    const signInKinds = await this.signInKinds();
    const now = this.#now();
    const session = this.#store.session(cookies.session, now);
    return session === null
      ? {
          signedIn: false,
          ended: this.#store.endReason(cookies.session, now),
        }
      : {
          signedIn: true,
          ...this.#store.accounts.overview(session, {
            signInKinds,
            provedDiscord: this.#store.pendingChanges.provesOwnDiscord(
              cookies,
              now,
            ),
          }),
        };
  }

  /**
   * This browser's session, except one that began with something switched off.
   * It is only refused, so it works again later if it has not ended by then.
   */
  sessionOf(c: Context, { connected, forum }: Switches): string | undefined {
    const token = getCookie(c, SESSION_COOKIE);
    const kind = this.#store.session(token, this.#now())?.source.kind;
    return (kind === "discord" && !connected) || (kind === "forum" && !forum)
      ? undefined
      : token;
  }

  /** Begins a sign-in. The page sends the browser to `url`. */
  startSignIn({ headers }: Exchange, provider: Provider): { url: string } {
    return provider === "discord"
      ? this.#trips.toDiscord({ intent: "sign-in" }, "none", headers)
      : this.#trips.toForum({ intent: "sign-in" }, headers);
  }

  /** Begins a change. The browser gets the secret that lets it continue. */
  async start(
    { cookies, headers }: Exchange,
    action: "link" | "unlink",
    kind: IdentityKind,
  ): Promise<{ status: StartResult["status"] }> {
    const result = this.#store.pendingChanges.start(
      cookies.session,
      { action, kind },
      await this.signInKinds(),
      this.#now(),
    );
    if (result.status === "started")
      setPrivate(headers, CHANGE_COOKIE, result.change, LOGIN_TTL_SECONDS);
    return { status: result.status };
  }

  /** Begins a trip that only adds a proof to this browser's change. */
  prove({ cookies, headers }: Exchange, provider: Provider): { url: string } {
    if (
      cookies.change === undefined ||
      !this.#store.pendingChanges.open(cookies, this.#now())
    )
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Start again from your connected accounts.",
      });
    const intent = {
      intent: "prove",
      change: sessionHash(cookies.change),
    } as const;
    return provider === "discord"
      ? this.#trips.toDiscord(intent, "consent", headers)
      : this.#trips.toForum(intent, headers);
  }

  pending({ cookies }: Exchange): PendingView | null {
    return this.#store.pendingChanges.view(cookies, this.#now());
  }

  async confirm(
    { cookies, headers }: Exchange,
    previewId: string,
  ): Promise<{ status: ConfirmResult["status"]; signedIn: boolean }> {
    const signInKinds = await this.signInKinds();
    const now = this.#now();
    const result = this.#store.pendingChanges.confirm(
      cookies,
      previewId,
      signInKinds,
      now,
    );
    if (!("session" in result))
      return {
        status: result.status,
        signedIn: this.#store.session(cookies.session, now) !== null,
      };
    setPrivate(headers, CHANGE_COOKIE, "", 0);
    // Removing the method this browser signed in with signs it out. The dead
    // cookie stays, so the page can still say why.
    if (result.session !== null) {
      const { token, expiresAt } = result.session;
      setPrivate(headers, SESSION_COOKIE, token, expiresAt - now);
    }
    return { status: result.status, signedIn: result.session !== null };
  }

  /** The account's latest changes, or none for a browser that isn't signed in. */
  recentChanges({ cookies }: Exchange): SignInChange[] {
    const session = this.#store.session(cookies.session, this.#now());
    return session === null
      ? []
      : this.#store.accounts.events.recent(session.accountId);
  }

  /**
   * Signs out this browser and the account's others. If this one no longer was,
   * nobody is. The dead cookie then stays, so the page can still say why.
   */
  signOutEverywhere({ cookies, headers }: Exchange): {
    status: SignOutResult;
    ended: EndReason | null;
  } {
    const now = this.#now();
    const status = this.#store.accounts.signOutEverywhere(cookies.session, now);
    if (status === "not-signed-in")
      return { status, ended: this.#store.endReason(cookies.session, now) };
    setPrivate(headers, SESSION_COOKIE, "", 0);
    setPrivate(headers, CHANGE_COOKIE, "", 0);
    return { status, ended: null };
  }

  /** Begins taking a forum user off its account. It needs no session. */
  startForumRemoval({ headers }: Exchange): { url: string } {
    return this.#trips.toForum({ intent: "remove-forum" }, headers);
  }

  async forumRemoval({ cookies }: Exchange): Promise<RemovalView | null> {
    const signInKinds = await this.signInKinds();
    return this.#store.forumRemoval.view(
      cookies.removal,
      signInKinds,
      this.#now(),
    );
  }

  /** `next` is where the forum ends sessions that this removal cannot. */
  async confirmForumRemoval(
    { cookies, headers }: Exchange,
    id: string,
  ): Promise<{ status: RemovalResult; next: string | null }> {
    const signInKinds = await this.signInKinds();
    const { forumRemoval } = this.#store;
    const now = this.#now();
    const status = forumRemoval.confirm(cookies.removal, id, signInKinds, now);
    if (status !== "removed") return { status, next: null };
    setPrivate(headers, REMOVAL_COOKIE, "", 0);
    return { status, next: this.#forum?.site.endSessionsUrl ?? null };
  }

  cancelForumRemoval({ headers }: Exchange): void {
    setPrivate(headers, REMOVAL_COOKIE, "", 0);
  }

  /** Whether this browser has a change under way. */
  isChanging(c: Context): boolean {
    return this.#store.pendingChanges.open(holderOf(c), this.#now());
  }

  /** Whether Discord can be used right now, so pages offer it only then. */
  get hasDiscord(): boolean {
    return this.#discord !== null;
  }

  /**
   * Adds the proof a typed code stands for to this browser's change. Without a
   * change the code is not even looked at. The preview then names the player.
   */
  proveWithCode(c: Context, codes: Codes, typed: string): CodeDestination {
    const holder = holderOf(c);
    const now = this.#now();
    if (!this.#store.pendingChanges.open(holder, now))
      return { to: DESTINATION["nothing-pending"] };
    const used = codes.use("connect", typed, networksOf(c));
    if (used.status !== "right") return { trouble: used.status };
    const result = this.#store.pendingChanges.attach(holder, used.proof, now);
    return { to: DESTINATION[result] };
  }

  cancel({ cookies, headers }: Exchange): void {
    this.#store.pendingChanges.cancel(cookies, this.#now());
    setPrivate(headers, CHANGE_COOKIE, "", 0);
  }

  addRoutes(app: Hono): void {
    app.get("/connect", async (c) => {
      if (!(await this.enabled())) return c.notFound();
      const refusal = notOpened(c);
      if (refusal !== null) return refusal;
      return c.redirect(DESTINATION[this.#provePlayer(c)], 303);
    });
    app.get(DISCORD_CALLBACK_PATH, async (c) => {
      if (this.#discord === null || !(await this.enabled()))
        return c.notFound();
      const refusal = notOpened(c);
      if (refusal !== null) return refusal;
      const result = await this.#trips.fromDiscord(c, this.#discord);
      return c.redirect(DESTINATION[this.#finish(c, result)], 303);
    });
    app.get(FORUM_CALLBACK_PATH, async (c) => {
      const { forum } = await this.switches();
      if (!forum || this.#forum === undefined) return c.notFound();
      const refusal = notOpened(c);
      if (refusal !== null) return refusal;
      const result = this.#trips.fromForum(c, this.#forum.site);
      return c.redirect(DESTINATION[this.#finish(c, result)], 303);
    });
  }

  /** A link from the game only ever adds a proof. It never signs anyone in. */
  #provePlayer(c: Context): Destination {
    const now = this.#now();
    const claims = readConnect(c.req.query("t"), this.#linkKey, now);
    if (claims === null) return "proof-refused";
    return this.#store.pendingChanges.attach(
      holderOf(c),
      {
        nonce: claims.nonce,
        issuedAt: claims.issuedAt,
        expiresAt: claims.expiresAt,
        identity: { kind: "minecraft", subject: claims.playerId.toLowerCase() },
      },
      now,
    );
  }

  #finish(c: Context, result: TripResult): Destination {
    if (typeof result === "string") return result;
    const { attempt, proof } = result;
    switch (attempt.intent) {
      case "sign-in":
        return this.#signIn(c, proof);
      case "prove":
        return this.#addProof(c, attempt, proof);
      case "remove-forum": {
        const headers = new Headers();
        this.#store.forumRemoval.offer(headers, proof, this.#now());
        for (const cookie of headers.getSetCookie())
          c.header("Set-Cookie", cookie, { append: true });
        return "forum-removal";
      }
    }
  }

  #signIn(c: Context, proof: Proof): Destination {
    const token = sessionToken();
    const now = this.#now();
    if (!this.#store.consume(proof, token, now, getCookie(c, SESSION_COOKIE)))
      return "expired";
    c.header(
      "Set-Cookie",
      privateCookie(
        SESSION_COOKIE,
        token,
        SESSION_TTL_SECONDS[proof.identity.kind],
      ),
      { append: true },
    );
    return "signed-in";
  }

  #addProof(
    c: Context,
    attempt: Extract<Attempt, { intent: "prove" }>,
    proof: Proof,
  ): Destination {
    const holder = holderOf(c);
    // The change this trip was for, not whichever one is open now.
    if (
      holder.change === undefined ||
      sessionHash(holder.change) !== attempt.change
    )
      return "nothing-pending";
    return this.#store.pendingChanges.attach(holder, proof, this.#now());
  }
}

export function holderOf(c: Context): Exchange["cookies"] {
  return {
    session: getCookie(c, SESSION_COOKIE),
    change: getCookie(c, CHANGE_COOKIE),
    removal: getCookie(c, REMOVAL_COOKIE),
  };
}
