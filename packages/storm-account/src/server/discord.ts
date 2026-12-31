import { createHash } from "node:crypto";
import { z } from "zod";
import { Identity } from "./identity.ts";

export const DISCORD_ISSUER = "https://discord.com";
export const DISCORD_CALLBACK_PATH = "/login/discord/callback";
/** The "Server Bridge" application. Public, and useless without its secret. */
export const DISCORD_CLIENT_ID = "1119453338468089868";

const API = "https://discord.com/api/v10";
const Token = z.object({
  access_token: z.string().min(1),
  token_type: z.literal("Bearer"),
});
const User = z.object({
  id: z.string(),
  /** Unique to one person. The display name is not, so it could be copied. */
  username: z.string().min(1).max(32),
});

/** Names the step that failed, and never what Discord sent or was sent. */
export class DiscordError extends Error {
  /**
   * `refused-code` is Discord refusing the code, which anyone can cause by
   * inventing one. `busy` is Discord or our own limit asking us to wait.
   */
  readonly reason: "failed" | "refused-code" | "busy";

  constructor(step: string, reason: DiscordError["reason"] = "failed") {
    super(`Discord sign-in failed: ${step}`);
    this.name = "DiscordError";
    this.reason = reason;
  }
}

export type DiscordUser = {
  identity: Extract<Identity, { kind: "discord" }>;
  username: string;
};

/** Sign-ins sent to Discord at once, and how many more it allows each second. */
const BURST = 30;
const PER_SECOND = 1;

/**
 * Bounds how fast strangers can make this server call Discord, which would
 * otherwise block everyone's sign-in for a while. It is shared by all visitors,
 * so a flood can still make others wait.
 */
export class Throttle {
  #left = BURST;
  #at = 0;

  take(now: number): boolean {
    const refill = Math.max(0, now - this.#at) * PER_SECOND;
    this.#left = Math.min(BURST, this.#left + refill);
    this.#at = Math.max(this.#at, now);
    if (this.#left < 1) return false;
    this.#left--;
    return true;
  }
}

type Request = (url: string, init: RequestInit) => Promise<Response>;

/** Discord's OAuth2 code grant with PKCE. It keeps no token after `userFor`. */
export class Discord {
  readonly #secret: string;
  readonly #redirectUri: string;
  readonly #request: Request;

  constructor(options: { secret: string; origin: string; request?: Request }) {
    this.#secret = options.secret;
    this.#redirectUri = `${options.origin}${DISCORD_CALLBACK_PATH}`;
    this.#request = options.request ?? fetch;
  }

  /**
   * `prompt` is `none` to send back someone who approved before, or `consent` to
   * show which Discord account is in use and let them change it.
   */
  authorizeUrl({
    state,
    verifier,
    prompt,
  }: {
    state: string;
    verifier: string;
    prompt: "none" | "consent";
  }) {
    const url = new URL("https://discord.com/oauth2/authorize");
    url.search = new URLSearchParams({
      client_id: DISCORD_CLIENT_ID,
      response_type: "code",
      scope: "identify",
      redirect_uri: this.#redirectUri,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      prompt,
    }).toString();
    return url.href;
  }

  /** Who approved, from the code Discord sent back. Throws `DiscordError`. */
  async userFor(code: string, verifier: string): Promise<DiscordUser> {
    const token = await this.#json("token", Token, `${API}/oauth2/token`, {
      method: "POST",
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: this.#secret,
        grant_type: "authorization_code",
        code,
        redirect_uri: this.#redirectUri,
        code_verifier: verifier,
      }),
    });
    const user = await this.#json("user", User, `${API}/users/@me`, {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    const identity = Identity.safeParse({ kind: "discord", subject: user.id });
    if (!identity.success || identity.data.kind !== "discord")
      throw new DiscordError("user ID was not understood");
    return { identity: identity.data, username: user.username };
  }

  async #json<Schema extends z.ZodType>(
    step: "token" | "user",
    schema: Schema,
    url: string,
    init: RequestInit,
  ): Promise<z.output<Schema>> {
    let body: unknown;
    try {
      const response = await this.#request(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok)
        throw new DiscordError(
          `${step} request returned ${String(response.status)}`,
          response.status === 429
            ? "busy"
            : step === "token" && response.status === 400
              ? "refused-code"
              : "failed",
        );
      body = await response.json();
    } catch (error) {
      if (error instanceof DiscordError) throw error;
      throw new DiscordError(`${step} request did not complete`);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success)
      throw new DiscordError(`${step} answer was not understood`);
    return parsed.data;
  }
}
