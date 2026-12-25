import { MediaError } from "./errors.ts";
import { loginStep } from "./plex-login.ts";
import {
  matchesHash,
  randomToken,
  tokenHash,
  type CredentialCipher,
} from "./security.ts";
import {
  permissionSnapshot,
  refreshPlexAccountAccess,
} from "./plex-account-access.ts";
import type {
  AuthStore,
  MediaActor,
  PlexAuthentication,
  MediaAuthOptions,
} from "./auth.ts";

/** How long reads may rely on one answer from Plex about an account. */
const ACCESS_CHECK_LIFETIME_MS = 60_000;

type AccessCheck = {
  credential: string;
  outcome: Promise<MediaActor | null>;
  /** Unset while Plex is still being asked. */
  expiresAt?: number;
};

export class MediaAuth {
  private readonly now: () => Date;
  private readonly accessChecks = new Map<string, AccessCheck>();
  constructor(
    private readonly store: AuthStore,
    private readonly plex: PlexAuthentication,
    private readonly cipher: CredentialCipher,
    private readonly options: MediaAuthOptions,
  ) {
    this.now = options.clock ?? (() => new Date());
  }

  async start() {
    const pin = await this.plex.createPin();
    const browserToken = randomToken();
    const id = crypto.randomUUID();
    await this.store.saveLogin({
      id,
      pinId: pin.id,
      pinCode: pin.code,
      browserHash: tokenHash(browserToken),
      expiresAt: pin.expiresAt,
      encryptedDevice: this.cipher.encrypt(pin.deviceState, `login:${id}`),
    });
    return {
      id,
      authorizationUrl: pin.authorizationUrl,
      expiresAt: pin.expiresAt.toISOString(),
      browserToken,
    };
  }

  async poll(id: string, browserToken: string) {
    const now = this.now();
    const login = await loginStep("login_lookup", () =>
      this.store.getLogin(id),
    );
    if (
      !login ||
      login.expiresAt <= now ||
      !matchesHash(browserToken, login.browserHash)
    ) {
      throw new MediaError(
        "login_expired",
        "Login expired or belongs to another browser",
        401,
      );
    }
    const { deviceState, identity } = await loginStep(
      "resolve_pin",
      async () => {
        const state = this.cipher.decrypt(login.encryptedDevice, `login:${id}`);
        return {
          deviceState: state,
          identity: await this.plex.resolvePin(
            login.pinId,
            login.pinCode,
            state,
          ),
        };
      },
    );
    if (!identity) return null;
    const access = await loginStep("library_access", () =>
      this.plex.resolveServerAccess(identity.token, "login"),
    );
    if (access?.accountId !== identity.accountId) {
      throw new MediaError(
        "server_access_required",
        "This Plex account does not have access to a permitted library on the configured server",
        403,
      );
    }
    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const expiresAt = new Date(now.getTime() + this.options.sessionLifetimeMs);
    const actor = await loginStep("login_commit", () =>
      this.store.completeLogin({
        loginId: id,
        now,
        accountId: identity.accountId,
        displayName: identity.displayName,
        ownerAccountId: this.options.ownerAccountId,
        access: permissionSnapshot(access),
        encryptedCredential: this.cipher.encrypt(
          JSON.stringify({
            token: identity.token,
            serverToken: access.serverToken,
            deviceState,
          }),
          `plex:${identity.accountId}`,
        ),
        sessionId: tokenHash(sessionToken),
        csrfHash: tokenHash(csrfToken),
        expiresAt,
      }),
    );
    return { actor, sessionToken, csrfToken, expiresAt };
  }

  /**
   * The session itself is read every time. Asking Plex about the account takes
   * several calls, and a page asks for dozens of pictures at once, so a caller
   * that only reads may share an answer. Changes always ask again.
   */
  async authenticate(
    token: string | undefined,
    options?: { shareAccessCheck: boolean },
  ) {
    if (token === undefined || token.length === 0)
      throw new MediaError("unauthenticated", "Sign in with Plex", 401);
    const id = tokenHash(token);
    const session = await this.store.getSession(id, this.now());
    if (!session) {
      this.accessChecks.delete(id);
      throw new MediaError(
        "session_expired",
        "Session expired; sign in again",
        401,
      );
    }
    const shared =
      options?.shareAccessCheck === true
        ? this.accessChecks.get(id)
        : undefined;
    if (
      shared?.expiresAt !== undefined &&
      shared.expiresAt > this.now().getTime() &&
      shared.credential === session.encryptedCredential
    )
      return { actor: session.actor, csrfHash: session.csrfHash };
    const asking = shared?.expiresAt === undefined ? shared : undefined;
    const actor = await (asking?.outcome ?? this.checkAccess(id, session));
    if (actor === null) {
      await this.store.revokeSession(id);
      throw new MediaError(
        "server_access_revoked",
        "Access to the permitted Plex libraries was revoked",
        403,
      );
    }
    return { actor, csrfHash: session.csrfHash };
  }

  private async checkAccess(
    id: string,
    session: { actor: MediaActor; encryptedCredential: string },
  ): Promise<MediaActor | null> {
    const now = this.now().getTime();
    for (const [key, check] of this.accessChecks)
      if (check.expiresAt !== undefined && check.expiresAt <= now)
        this.accessChecks.delete(key);
    const check: AccessCheck = {
      credential: session.encryptedCredential,
      outcome: refreshPlexAccountAccess(session, {
        store: this.store,
        plex: this.plex,
        cipher: this.cipher,
      }),
    };
    this.accessChecks.set(id, check);
    let allowed = false;
    try {
      const actor = await check.outcome;
      allowed = actor !== null;
      return actor;
    } finally {
      // A refusal or a failure is never remembered, and outlives no newer check.
      if (allowed)
        check.expiresAt = this.now().getTime() + ACCESS_CHECK_LIFETIME_MS;
      else if (this.accessChecks.get(id) === check)
        this.accessChecks.delete(id);
    }
  }

  verifyCsrf(token: string | undefined, expectedHash: string): void {
    if (
      token === undefined ||
      token.length === 0 ||
      !matchesHash(token, expectedHash)
    )
      throw new MediaError(
        "csrf_required",
        "A valid CSRF token is required",
        403,
      );
  }

  async logout(token: string): Promise<void> {
    this.accessChecks.delete(tokenHash(token));
    await this.store.revokeSession(tokenHash(token));
  }
}
