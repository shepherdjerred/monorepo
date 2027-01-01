import { reportServerError } from "@shepherdjerred/errors-config/server";
import { TRPCError } from "@trpc/server";
import type { Context, Hono } from "hono";
import { deleteCookie, generateCookie, getCookie } from "hono/cookie";
import type { AccountOverview, SignOutResult } from "./accounts.ts";
import {
  ATTEMPT_COOKIE,
  Attempts,
  proofNonceOf,
  stateOf,
  usedNonceOf,
  verifierOf,
  type Attempt,
  type Intent,
} from "./attempts.ts";
import {
  LOGIN_TTL_SECONDS,
  SESSION_COOKIE,
  SESSION_OPTIONS,
  SESSION_TTL_SECONDS,
  readConnect,
  sessionHash,
  sessionToken,
} from "./auth.ts";
import type { Codes } from "./codes/codes.ts";
import {
  DISCORD_CALLBACK_PATH,
  DISCORD_ISSUER,
  DiscordError,
  type Discord,
} from "./discord.ts";
import type { IdentityKind, Proof } from "./identity.ts";
import type { SignInChange } from "./identity-events.ts";
import { notOpened } from "./login.ts";
import type {
  AttachResult,
  ConfirmResult,
  ConnectionKind,
  Holder,
  PendingView,
  StartResult,
} from "./pending.ts";
import type { EndReason } from "./sessions.ts";
import type { AccountStore } from "./store.ts";
import { TripThrottle, networksOf } from "./throttle.ts";

export const CHANGE_COOKIE = "__Host-storm-change";

export type ConnectionOptions = {
  /** Whether people can use other sign-in methods. While off, no route exists. */
  enabled: () => Promise<boolean>;
  /** Null until the client secret is configured. */
  discord: Discord | null;
  /** Where unexpected failures go. Defaults to the error tracker. */
  report?: (error: unknown) => void;
};

/** One request: the cookies it brought, and the headers of its answer. */
export type Exchange = { cookies: Holder; headers: Headers };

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
} as const satisfies Record<AttachResult, string> & Record<string, string>;
type Destination = keyof typeof DESTINATION;
/** Where a typed code leads, or why to ask for it again. */
type CodeDestination = { to: string } | { trouble: "wrong" | "limited" };

type Overview =
  | { signedIn: false; ended: EndReason | null }
  | ({ signedIn: true } & AccountOverview);

/** Signing in with Discord, and connecting sign-in methods to an account. */
export class Connections {
  readonly enabled: () => Promise<boolean>;
  readonly #discord: Discord | null;
  readonly #report: (error: unknown) => void;
  readonly #store: AccountStore;
  readonly #linkKey: Uint8Array;
  readonly #now: () => number;
  readonly #attempts = new Attempts();
  #reportedMissingSecret = false;
  readonly #trips = new TripThrottle();

  constructor(
    { enabled, discord, report = reportServerError }: ConnectionOptions,
    {
      store,
      linkKey,
      now,
    }: { store: AccountStore; linkKey: Uint8Array; now: () => number },
  ) {
    this.enabled = enabled;
    this.#discord = discord;
    this.#report = report;
    this.#store = store;
    this.#linkKey = linkKey;
    this.#now = now;
  }

  /** The kinds that can sign in right now. */
  async #signInKinds(): Promise<ReadonlySet<IdentityKind>> {
    return new Set(
      this.#discord !== null && (await this.enabled())
        ? ["minecraft", "discord"]
        : ["minecraft"],
    );
  }

  /** The account's methods, or why this browser is no longer signed in. */
  async overview({ cookies }: Exchange): Promise<Overview> {
    const signInKinds = await this.#signInKinds();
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
   * This browser's session, except one from Discord while `connected` is false.
   * It is only refused, so it works again later if it has not ended by then.
   */
  sessionOf(c: Context, connected: boolean): string | undefined {
    const token = getCookie(c, SESSION_COOKIE);
    const session = this.#store.session(token, this.#now());
    return !connected && session?.source.kind === "discord" ? undefined : token;
  }

  /** Begins a sign-in. The page sends the browser to `url`. */
  startSignIn({ headers }: Exchange): { url: string } {
    return this.#toDiscord({ intent: "sign-in" }, "none", headers);
  }

  /** Begins a change. The browser gets the secret that lets it continue. */
  async start(
    { cookies, headers }: Exchange,
    action: "link" | "unlink",
    kind: ConnectionKind,
  ): Promise<{ status: StartResult["status"] }> {
    const result = this.#store.pendingChanges.start(
      cookies.session,
      { action, kind },
      await this.#signInKinds(),
      this.#now(),
    );
    if (result.status === "started")
      setPrivate(headers, CHANGE_COOKIE, result.change, LOGIN_TTL_SECONDS);
    return { status: result.status };
  }

  /** Begins a trip to Discord that only adds a proof to this browser's change. */
  proveWithDiscord({ cookies, headers }: Exchange): { url: string } {
    if (
      cookies.change === undefined ||
      !this.#store.pendingChanges.open(cookies, this.#now())
    )
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Start again from your connected accounts.",
      });
    return this.#toDiscord(
      { intent: "prove", change: sessionHash(cookies.change) },
      "consent",
      headers,
    );
  }

  pending({ cookies }: Exchange): PendingView | null {
    return this.#store.pendingChanges.view(cookies, this.#now());
  }

  async confirm(
    { cookies, headers }: Exchange,
    previewId: string,
  ): Promise<{ status: ConfirmResult["status"]; signedIn: boolean }> {
    const signInKinds = await this.#signInKinds();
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
      const to = await this.#returnFromDiscord(c, this.#discord);
      return c.redirect(DESTINATION[to], 303);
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

  async #returnFromDiscord(c: Context, discord: Discord): Promise<Destination> {
    const now = this.#now();
    const attempt = this.#attempts.read(
      getCookie(c, ATTEMPT_COOKIE),
      c.req.query("state"),
      now,
    );
    // Keep the cookie: a link from another site must not cancel a real trip.
    if (attempt === null) return "expired";
    // Nothing follows from a cancelled trip, so there is no state to use up.
    if (c.req.query("error") === "access_denied") {
      deleteCookie(c, ATTEMPT_COOKIE, SESSION_OPTIONS);
      return "cancelled";
    }
    // Before the state is used up, so a flood writes nothing either.
    if (!this.#trips.take(networksOf(c), now)) return "busy";
    deleteCookie(c, ATTEMPT_COOKIE, SESSION_OPTIONS);
    // Before anything slow, so a repeat cannot run alongside this one.
    if (!this.#store.useOnce(usedNonceOf(attempt), attempt.expiresAt, now))
      return "expired";
    if (c.req.query("iss") !== DISCORD_ISSUER) return "failed";
    const code = c.req.query("code");
    if (code === undefined || !/^[\w.-]{1,512}$/u.test(code)) return "failed";

    let proof: Proof;
    try {
      const user = await discord.userFor(code, verifierOf(attempt));
      proof = {
        ...user,
        nonce: proofNonceOf(attempt),
        // Discord does not say when. The start is the safe answer: whatever
        // refuses older proofs refuses everything begun before it.
        issuedAt: attempt.expiresAt - LOGIN_TTL_SECONDS,
        expiresAt: attempt.expiresAt,
      };
    } catch (error) {
      if (!(error instanceof DiscordError)) throw error;
      // Reporting a refused code would let anyone fill the error log.
      if (error.reason !== "refused-code") this.#report(error);
      return error.reason === "busy" ? "busy" : "failed";
    }
    return attempt.intent === "sign-in"
      ? this.#signIn(c, proof)
      : this.#proveDiscord(c, attempt, proof);
  }

  #signIn(c: Context, proof: Proof): Destination {
    const token = sessionToken();
    const now = this.#now();
    if (!this.#store.consume(proof, token, now, getCookie(c, SESSION_COOKIE)))
      return "expired";
    c.header(
      "Set-Cookie",
      privateCookie(SESSION_COOKIE, token, SESSION_TTL_SECONDS.discord),
      { append: true },
    );
    return "signed-in";
  }

  #proveDiscord(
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

  #toDiscord(
    intent: Intent,
    prompt: "none" | "consent",
    headers: Headers,
  ): { url: string } {
    if (this.#discord === null) {
      // Once for each process, because anyone can ask again and again.
      if (!this.#reportedMissingSecret)
        this.#report(new Error("The Discord client secret is not set"));
      this.#reportedMissingSecret = true;
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Discord sign-in is not available right now.",
      });
    }
    const { attempt, cookie } = this.#attempts.start(intent, this.#now());
    setPrivate(headers, ATTEMPT_COOKIE, cookie, LOGIN_TTL_SECONDS);
    return {
      url: this.#discord.authorizeUrl({
        state: stateOf(attempt),
        verifier: verifierOf(attempt),
        prompt,
      }),
    };
  }
}

export function holderOf(c: Context): Holder {
  return {
    session: getCookie(c, SESSION_COOKIE),
    change: getCookie(c, CHANGE_COOKIE),
  };
}

function privateCookie(name: string, value: string, maxAge: number): string {
  return generateCookie(name, value, { ...SESSION_OPTIONS, maxAge });
}

function setPrivate(
  headers: Headers,
  name: string,
  value: string,
  maxAge: number,
): void {
  headers.append("Set-Cookie", privateCookie(name, value, maxAge));
}
