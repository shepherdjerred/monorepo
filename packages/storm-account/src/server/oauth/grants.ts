import { createHash } from "node:crypto";
import { constantTimeEqual } from "@shepherdjerred/console-server";
import { sessionHash, sessionToken } from "#account/server/auth.ts";

export const GRANT_SECONDS = 60;
/** Far more than can be used in a minute. Beyond this, the oldest goes. */
const MAX_GRANTS = 1000;

/** What a code or a token stands for. It is kept in memory only. */
type Grant = {
  /** The browser's session. What it gives ends when that session does. */
  session: string;
  accountId: string;
  /** Whether its owner just proved they may connect a first forum user. */
  mayLink: boolean;
  /**
   * The ID the forum got for the account. A token gives no other one, so it
   * cannot be used for a second link after that forum user left.
   */
  subject?: string;
  expiresAt: number;
};
type Code = Grant & {
  redirectUri: string;
  /** The PKCE challenge (S256), if the forum sent one. */
  challenge: string | undefined;
  /** The hash of the token it was exchanged for, once it was. */
  token: string | null;
};

/**
 * Authorization codes and access tokens for the forum. Each is random, lasts a
 * minute and is kept as a hash, in memory. A restart cancels them, and the forum
 * then asks the member to try again. That relies on there being one replica.
 */
export class Grants {
  readonly #codes = new Map<string, Code>();
  readonly #tokens = new Map<string, Grant>();

  issue(
    grant: Pick<
      Code,
      "session" | "accountId" | "mayLink" | "redirectUri" | "challenge"
    >,
    now: number,
  ): string {
    // One for each account, so that no one can push out everyone else's.
    for (const [other, { accountId, token }] of this.#codes)
      if (accountId === grant.accountId) {
        this.#codes.delete(other);
        if (token !== null) this.#tokens.delete(token);
      }
    const code = sessionToken();
    keep(
      this.#codes,
      sessionHash(code),
      { ...grant, expiresAt: now + GRANT_SECONDS, token: null },
      now,
    );
    return code;
  }

  /**
   * Turns a code into a token, once. A second use means that someone else had the
   * code too, so the first token stops working. The caller has checked the client.
   */
  exchange(
    code: string,
    { redirectUri, verifier }: { redirectUri: string; verifier?: string },
    now: number,
  ): string | null {
    const entry = this.#codes.get(sessionHash(code));
    if (entry === undefined || entry.expiresAt <= now) return null;
    if (entry.token !== null) {
      this.#tokens.delete(entry.token);
      return null;
    }
    const token = sessionToken();
    entry.token = sessionHash(token);
    if (entry.redirectUri !== redirectUri || !proves(entry.challenge, verifier))
      return null;
    const { session, accountId, mayLink } = entry;
    keep(
      this.#tokens,
      entry.token,
      { session, accountId, mayLink, expiresAt: now + GRANT_SECONDS },
      now,
    );
    return token;
  }

  /** What a current token stands for. */
  read(token: string, now: number): Grant | null {
    const grant = this.#tokens.get(sessionHash(token));
    return grant === undefined || grant.expiresAt <= now ? null : grant;
  }

  /** Whether the forum may get this ID with a token. The first one is kept. */
  fixSubject(grant: Grant, subject: string): boolean {
    grant.subject ??= subject;
    return grant.subject === subject;
  }
}

/** A verifier without a challenge is refused too: the two were mixed up. */
function proves(
  challenge: string | undefined,
  verifier: string | undefined,
): boolean {
  if (challenge === undefined || verifier === undefined)
    return challenge === verifier;
  const made = createHash("sha256").update(verifier).digest("base64url");
  return constantTimeEqual(made, challenge);
}

/** All last equally long, so the first to go is always the oldest. */
function keep<Value extends Grant>(
  held: Map<string, Value>,
  key: string,
  value: Value,
  now: number,
): void {
  for (const [other, { expiresAt }] of held) {
    if (expiresAt > now && held.size < MAX_GRANTS) break;
    held.delete(other);
  }
  held.set(key, value);
}
