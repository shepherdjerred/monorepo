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
/** How long high-fanout artwork reads may reuse a verified session lookup. */
const ARTWORK_SESSION_CACHE_TTL_MS = 10_000;
const ARTWORK_SESSION_CACHE_MAX_ENTRIES = 1000;

type StoredSession = NonNullable<Awaited<ReturnType<AuthStore["getSession"]>>>;
type CachedSession = { session: StoredSession; expiresAt: number };

type AccessCheck = {
  credential: string;
  outcome: Promise<MediaActor | null>;
  /** Unset while Plex is still being asked. */
  expiresAt?: number;
};

export class MediaAuth {
  private readonly now: () => Date;
  private readonly accessChecks = new Map<string, AccessCheck>();
  private readonly sessionCache = new Map<string, CachedSession>();
  private readonly sessionLookups = new Map<
    string,
    Promise<StoredSession | null>
  >();
  constructor(
    private readonly store: AuthStore,
    private readonly plex: PlexAuthentication,
    private readonly cipher: CredentialCipher,
    private readonly options: MediaAuthOptions,
  ) {
    this.now = options.clock ?? (() => new Date());
  }

  async start() {
    await this.store.prepareLoginSlot?.(this.now());
    const id = crypto.randomUUID();
    const pin = await this.plex.createPin(id);
    const browserToken = randomToken();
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
   * The session itself is read every time except for high-fanout artwork reads
   * (`cacheSession: true`), which share a bounded 10-second lookup cache that
   * is cleared immediately on logout or revocation. Changes always read PG and
   * ask Plex again.
   */
  async authenticate(
    token: string | undefined,
    options?: { shareAccessCheck: boolean; cacheSession?: boolean },
  ) {
    if (token === undefined || token.length === 0)
      throw new MediaError("unauthenticated", "Sign in with Plex", 401);
    const id = tokenHash(token);
    const session = await this.loadSession(
      id,
      this.now(),
      options?.cacheSession === true,
    );
    if (!session) {
      this.invalidateSession(id);
      throw new MediaError(
        "session_expired",
        "Session expired; sign in again",
        401,
      );
    }
    const actor = await this.resolveAccess(
      id,
      session,
      options?.shareAccessCheck === true,
    );
    if (actor === null) {
      this.invalidateSession(id);
      await this.store.revokeSession(id);
      throw new MediaError(
        "server_access_revoked",
        "Access to the permitted Plex libraries was revoked",
        403,
      );
    }
    return { actor, csrfHash: session.csrfHash };
  }

  private resolveAccess(
    id: string,
    session: StoredSession,
    shareAccessCheck: boolean,
  ): Promise<MediaActor | null> {
    const shared = shareAccessCheck ? this.accessChecks.get(id) : undefined;
    if (
      shared?.expiresAt !== undefined &&
      shared.expiresAt > this.now().getTime() &&
      shared.credential === session.encryptedCredential
    )
      return Promise.resolve(session.actor);
    const asking = shared?.expiresAt === undefined ? shared : undefined;
    return asking?.outcome ?? this.checkAccess(id, session);
  }

  private invalidateSession(id: string): void {
    this.accessChecks.delete(id);
    this.sessionCache.delete(id);
    this.sessionLookups.delete(id);
  }

  private rememberSession(
    id: string,
    session: StoredSession,
    nowMs: number,
  ): void {
    const ttlExpiry = nowMs + ARTWORK_SESSION_CACHE_TTL_MS;
    const expiresAt =
      session.expiresAt === undefined
        ? ttlExpiry
        : Math.min(ttlExpiry, session.expiresAt.getTime());
    if (expiresAt <= nowMs) return;
    this.sessionCache.delete(id);
    this.sessionCache.set(id, { session, expiresAt });
    while (this.sessionCache.size > ARTWORK_SESSION_CACHE_MAX_ENTRIES) {
      const oldest = this.sessionCache.keys().next().value;
      if (oldest === undefined) break;
      this.sessionCache.delete(oldest);
    }
  }

  private async loadSession(
    id: string,
    now: Date,
    useCache: boolean,
  ): Promise<StoredSession | null> {
    const nowMs = now.getTime();
    if (!useCache) {
      const session = await this.store.getSession(id, now);
      if (session === null) this.sessionCache.delete(id);
      return session;
    }
    const cached = this.sessionCache.get(id);
    if (cached !== undefined) {
      if (cached.expiresAt > nowMs) {
        this.sessionCache.delete(id);
        this.sessionCache.set(id, cached);
        return cached.session;
      }
      this.sessionCache.delete(id);
    }
    const existing = this.sessionLookups.get(id);
    if (existing !== undefined) return existing;
    const pending = this.fetchCachedSession(id, now);
    this.sessionLookups.set(id, pending);
    return pending;
  }

  private async fetchCachedSession(
    id: string,
    now: Date,
  ): Promise<StoredSession | null> {
    await Promise.resolve();
    const self = this.sessionLookups.get(id);
    if (self === undefined) return null;
    try {
      const session = await this.store.getSession(id, now);
      if (session !== null && this.sessionLookups.get(id) === self) {
        this.rememberSession(id, session, this.now().getTime());
      } else if (session === null) {
        this.sessionCache.delete(id);
      }
      return session;
    } finally {
      if (this.sessionLookups.get(id) === self) this.sessionLookups.delete(id);
    }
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
    const id = tokenHash(token);
    this.invalidateSession(id);
    await this.store.revokeSession(id);
  }
}
