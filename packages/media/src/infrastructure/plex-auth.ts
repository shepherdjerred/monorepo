import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { z } from "zod";
import type { PlexAuthentication } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { PlexServerAccess } from "#application/plex-access.ts";
import { PlexClient } from "#integrations/plex.ts";
import { IntegrationError } from "#integrations/http.ts";
import { plexUnavailable } from "#application/plex-login.ts";

const DeviceSchema = z.object({
  clientId: z.string(),
  keyId: z.string(),
  privateKey: z.string(),
});
const PinSchema = z.object({
  id: z.number().int(),
  code: z.string(),
  expiresAt: z.coerce.date(),
});
const ResultSchema = z.object({ authToken: z.string().nullable() });
const IdentitySchema = z.object({ id: z.number().int(), username: z.string() });
const ResourceSchema = z.array(
  z.object({
    clientIdentifier: z.string(),
    provides: z.string(),
    accessToken: z.string().nullable(),
  }),
);
const ServerAccessIdentitySchema = z.object({
  id: z.number().int().positive(),
  restricted: z.boolean(),
});
const MACHINE_ID_CACHE_TTL_MS = 5 * 60 * 1000;

export type PlexAuthSettings = {
  serverMachineId: string;
  serverUrl: string;
  permittedMovieSectionId: string;
  permittedTvSectionId: string;
  applicationName: string;
  returnUrl: string;
};

/** A fresh account login does not establish library access. Preserve refresh errors. */
function failLibraryRead(error: unknown, purpose?: "login"): never {
  if (!(error instanceof IntegrationError)) throw error;
  if (error.kind === "unavailable") throw plexUnavailable();
  if (purpose !== "login") throw error;
  if (error.kind === "authentication")
    throw new MediaError(
      "plex_login_access_denied",
      "Plex could not verify library access. Sign in with Plex again.",
      403,
    );
  if (error.kind === "rate-limited") throw plexUnavailable(429);
  throw error;
}

/** Dedicated device keys are registered for each login; existing apps are untouched. */
export class PlexPinAuthentication implements PlexAuthentication {
  private readonly machineIdCache = new Map<
    string,
    { value: string; expiresAt: number }
  >();

  constructor(
    private readonly settings: PlexAuthSettings,
    private readonly request: (
      input: URL | string,
      init?: RequestInit,
    ) => Promise<Response> = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private async json(
    url: URL | string,
    clientId: string,
    init: RequestInit = {},
  ) {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    headers.set("X-Plex-Product", this.settings.applicationName);
    headers.set("X-Plex-Client-Identifier", clientId);
    const options = {
      ...init,
      headers,
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    } satisfies RequestInit;
    let response: Response;
    try {
      response = await this.request(url, options);
    } catch {
      throw plexUnavailable();
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 498)
        throw new MediaError(
          "plex_token_expired",
          "Plex credentials require refresh",
          401,
        );
      throw plexUnavailable(response.status === 429 ? 429 : 502);
    }
    const value: unknown = await response.json();
    return value;
  }

  private jwt(deviceState: string, nonce?: string) {
    const device = DeviceSchema.parse(JSON.parse(deviceState));
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(
      JSON.stringify({ kid: device.keyId, alg: "EdDSA", typ: "JWT" }),
    ).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        aud: "plex.tv",
        iss: device.clientId,
        iat: now,
        exp: now + 300,
        scope: "username,friendly_name,restricted",
        ...(nonce === undefined ? {} : { nonce }),
      }),
    ).toString("base64url");
    const unsigned = `${header}.${payload}`;
    return {
      clientId: device.clientId,
      signed: `${unsigned}.${sign(null, Buffer.from(unsigned), createPrivateKey(device.privateKey)).toString("base64url")}`,
    };
  }

  private buildForwardUrl(loginId?: string): string {
    const base = new URL(this.settings.returnUrl);
    if (base.protocol !== "https:" && base.protocol !== "http:") {
      throw new MediaError(
        "invalid_return_url",
        "Plex return URL must use http or https",
        503,
      );
    }
    const forward = new URL(base.toString());
    if (loginId !== undefined && loginId.length > 0) {
      forward.searchParams.set("plex_login", loginId);
    }
    if (forward.origin !== base.origin) {
      throw new MediaError(
        "invalid_return_url",
        "Plex return URL must stay on the configured origin",
        503,
      );
    }
    return forward.toString();
  }

  async createPin(loginId?: string) {
    const keys = generateKeyPairSync("ed25519");
    const clientId = crypto.randomUUID();
    const keyId = crypto.randomUUID();
    const deviceState = JSON.stringify({
      clientId,
      keyId,
      privateKey: keys.privateKey.export({ format: "pem", type: "pkcs8" }),
    });
    const jwk = keys.publicKey.export({ format: "jwk" });
    const pin = PinSchema.parse(
      await this.json("https://clients.plex.tv/api/v2/pins", clientId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          strong: true,
          jwk: { ...jwk, kid: keyId, alg: "EdDSA", use: "sig" },
        }),
      }),
    );
    const parameters = new URLSearchParams({
      clientID: clientId,
      code: pin.code,
      "context[device][product]": this.settings.applicationName,
      forwardUrl: this.buildForwardUrl(loginId),
    });
    return {
      ...pin,
      deviceState,
      authorizationUrl: `https://app.plex.tv/auth#?${parameters.toString()}`,
    };
  }

  async resolvePin(id: number, code: string, deviceState: string) {
    const jwt = this.jwt(deviceState);
    const url = new URL(`https://clients.plex.tv/api/v2/pins/${String(id)}`);
    url.searchParams.set("deviceJWT", jwt.signed);
    url.searchParams.set("code", code);
    const pin = ResultSchema.parse(await this.json(url, jwt.clientId));
    if (pin.authToken === null) return null;
    const identity = IdentitySchema.parse(
      await this.json("https://plex.tv/api/v2/user", jwt.clientId, {
        headers: { "X-Plex-Token": pin.authToken },
      }),
    );
    return {
      accountId: String(identity.id),
      displayName: identity.username,
      token: pin.authToken,
    };
  }

  async resolveServerToken(token: string) {
    const resources = ResourceSchema.parse(
      await this.json(
        "https://plex.tv/api/v2/resources",
        "media-access-check",
        { headers: { "X-Plex-Token": token } },
      ),
    );
    const server = resources.find(
      (resource) =>
        resource.clientIdentifier === this.settings.serverMachineId &&
        resource.provides.split(",").includes("server"),
    );
    return server?.accessToken ?? null;
  }

  private async resolveMachineIdentifier(client: PlexClient): Promise<string> {
    const key = this.settings.serverUrl;
    const cached = this.machineIdCache.get(key);
    const now = this.now();
    if (cached !== undefined && now < cached.expiresAt) return cached.value;
    const machineId = await client.machineIdentifier();
    if (machineId === this.settings.serverMachineId) {
      this.machineIdCache.set(key, {
        value: machineId,
        expiresAt: this.now() + MACHINE_ID_CACHE_TTL_MS,
      });
    }
    return machineId;
  }

  async resolveServerAccess(
    token: string,
    purpose?: "login",
  ): Promise<PlexServerAccess | null> {
    const [serverToken, rawIdentity] = await Promise.all([
      this.resolveServerToken(token),
      this.json("https://plex.tv/api/v2/user", "media-access-check", {
        headers: { "X-Plex-Token": token },
      }),
    ]);
    if (serverToken === null) return null;
    const identity = ServerAccessIdentitySchema.parse(rawIdentity);
    const client = new PlexClient(
      {
        baseUrl: this.settings.serverUrl,
        token: serverToken,
        clientIdentifier: "media-access-check",
      },
      this.request,
    );
    let machineId: string;
    let sections;
    try {
      [machineId, sections] = await Promise.all([
        this.resolveMachineIdentifier(client),
        client.sections(),
      ]);
    } catch (error) {
      failLibraryRead(error, purpose);
    }
    if (machineId !== this.settings.serverMachineId)
      throw new MediaError(
        "plex_server_mismatch",
        "The configured Plex endpoint belongs to another server",
        503,
      );
    const permitted = sections.filter(
      (section) =>
        (section.key === this.settings.permittedMovieSectionId &&
          section.type === "movie") ||
        (section.key === this.settings.permittedTvSectionId &&
          section.type === "show"),
    );
    if (permitted.length === 0) return null;
    return {
      accountId: String(identity.id),
      serverMachineId: this.settings.serverMachineId,
      serverToken,
      permittedSectionIds: permitted.map((section) => section.key),
      permittedMediaKinds: permitted.map((section) =>
        section.type === "movie" ? "movie" : "series",
      ),
      plexRestricted: identity.restricted,
    };
  }

  async refresh(deviceState: string): Promise<string> {
    const device = DeviceSchema.parse(JSON.parse(deviceState));
    const { nonce } = z
      .object({ nonce: z.string() })
      .parse(
        await this.json(
          "https://clients.plex.tv/api/v2/auth/nonce",
          device.clientId,
        ),
      );
    const jwt = this.jwt(deviceState, nonce);
    const response = await this.json(
      "https://clients.plex.tv/api/v2/auth/token",
      device.clientId,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jwt: jwt.signed }),
      },
    );
    return z.object({ auth_token: z.string().min(1) }).parse(response)
      .auth_token;
  }
}
