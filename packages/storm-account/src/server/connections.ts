import { reportServerError } from "@shepherdjerred/bugsink-config/server";
import { TRPCError } from "@trpc/server";
import type { Context, Hono } from "hono";
import {
  deleteCookie,
  generateCookie,
  getCookie,
  setCookie,
} from "hono/cookie";
import {
  ATTEMPT_COOKIE,
  Attempts,
  proofNonceOf,
  stateOf,
  usedNonceOf,
  verifierOf,
} from "./attempts.ts";
import {
  LOGIN_TTL_SECONDS,
  SESSION_COOKIE,
  SESSION_OPTIONS,
  SESSION_TTL_SECONDS,
  sessionToken,
} from "./auth.ts";
import {
  DISCORD_CALLBACK_PATH,
  DISCORD_ISSUER,
  DiscordError,
  type Discord,
} from "./discord.ts";
import { notOpened } from "./login.ts";
import type { AccountStore } from "./store.ts";

export type ConnectionOptions = {
  /** Whether people can use other sign-in methods. While off, no route exists. */
  enabled: () => Promise<boolean>;
  /** Null until the client secret is configured. */
  discord: Discord | null;
  /** Where unexpected failures go. Defaults to the error tracker. */
  report?: (error: unknown) => void;
};

/** Every place a callback can send the browser. None comes from the request. */
const DESTINATION = {
  done: "/settings",
  expired: "/settings?login=expired",
  cancelled: "/settings?login=cancelled",
  failed: "/settings?login=failed",
} as const;

/** Signing in with Discord, and later connecting it to an account. */
export class Connections {
  readonly enabled: () => Promise<boolean>;
  readonly #discord: Discord | null;
  readonly #report: (error: unknown) => void;
  readonly #store: AccountStore;
  readonly #now: () => number;
  readonly #attempts = new Attempts();
  #reportedMissingSecret = false;

  constructor(
    { enabled, discord, report = reportServerError }: ConnectionOptions,
    store: AccountStore,
    now: () => number,
  ) {
    this.enabled = enabled;
    this.#discord = discord;
    this.#report = report;
    this.#store = store;
    this.#now = now;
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
  startSignIn(headers: Headers): { url: string } {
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
    const { attempt, cookie } = this.#attempts.start("sign-in", this.#now());
    headers.append(
      "Set-Cookie",
      generateCookie(ATTEMPT_COOKIE, cookie, {
        ...SESSION_OPTIONS,
        maxAge: LOGIN_TTL_SECONDS,
      }),
    );
    return {
      url: this.#discord.authorizeUrl({
        state: stateOf(attempt),
        verifier: verifierOf(attempt),
      }),
    };
  }

  addRoutes(app: Hono): void {
    app.get(DISCORD_CALLBACK_PATH, async (c) => {
      const discord = this.#discord;
      if (discord === null || !(await this.enabled())) return c.notFound();
      const refusal = notOpened(c);
      if (refusal !== null) return refusal;
      const go = (to: keyof typeof DESTINATION) =>
        c.redirect(DESTINATION[to], 303);

      const now = this.#now();
      const attempt = this.#attempts.read(
        getCookie(c, ATTEMPT_COOKIE),
        c.req.query("state"),
        now,
      );
      // Keep the cookie: a link from another site must not cancel a real trip.
      if (attempt === null) return go("expired");
      deleteCookie(c, ATTEMPT_COOKIE, SESSION_OPTIONS);
      // Before anything slow, so a repeat cannot run alongside this one.
      if (!this.#store.useOnce(usedNonceOf(attempt), attempt.expiresAt, now))
        return go("expired");
      if (c.req.query("iss") !== DISCORD_ISSUER) return go("failed");
      if (c.req.query("error") === "access_denied") return go("cancelled");
      const code = c.req.query("code");
      if (code === undefined || !/^[\w.-]{1,512}$/u.test(code))
        return go("failed");

      let user;
      try {
        user = await discord.userFor(code, verifierOf(attempt));
      } catch (error) {
        if (!(error instanceof DiscordError)) throw error;
        // Reporting a refused code would let anyone fill the error log.
        if (!error.refusedCode) this.#report(error);
        return go("failed");
      }
      const token = sessionToken();
      const signedIn = this.#store.consume(
        {
          nonce: proofNonceOf(attempt),
          identity: user.identity,
          username: user.username,
          // Discord does not say when. The start is the safe answer: whatever
          // refuses older proofs refuses everything begun before it.
          issuedAt: attempt.expiresAt - LOGIN_TTL_SECONDS,
          expiresAt: attempt.expiresAt,
        },
        token,
        this.#now(),
        getCookie(c, SESSION_COOKIE),
      );
      if (!signedIn) return go("expired");
      setCookie(c, SESSION_COOKIE, token, {
        ...SESSION_OPTIONS,
        maxAge: SESSION_TTL_SECONDS.discord,
      });
      return go("done");
    });
  }
}
