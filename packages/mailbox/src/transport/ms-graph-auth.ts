import { z } from "zod";

/**
 * Microsoft Graph OAuth scopes requested upfront so Outlook/Live/M365 accounts
 * can both read mail and move messages without re-consent if consumer IMAP tightens.
 */
export const MS_GRAPH_REQUIRED_SCOPES = [
  "https://graph.microsoft.com/Mail.ReadWrite",
  "offline_access",
] as const;

const MS_GRAPH_TOKEN_URL =
  "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const MS_GRAPH_TOKEN_SCOPE =
  "https://graph.microsoft.com/Mail.ReadWrite offline_access User.Read";
const MS_GRAPH_EXPIRY_BUFFER_MS = 60_000;

const MsGraphTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
});

export type MsGraphTokenRefresherOptions = {
  readonly clientId: string;
  readonly refreshToken: string;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly tokenUrl?: string | undefined;
  readonly now?: (() => number) | undefined;
};

export type MsGraphTokenRefresher = {
  readonly getAccessToken: () => Promise<string>;
};

export function createMsGraphTokenRefresher(
  options: MsGraphTokenRefresherOptions,
): MsGraphTokenRefresher {
  const fetchImpl = options.fetchImpl ?? fetch;
  const tokenUrl = options.tokenUrl ?? MS_GRAPH_TOKEN_URL;
  const now = options.now ?? (() => Date.now());

  let currentRefreshToken = options.refreshToken;
  let cachedAccessToken: string | undefined;
  let expiresAtMs = 0;

  return {
    getAccessToken: async () => {
      if (
        cachedAccessToken !== undefined &&
        now() < expiresAtMs - MS_GRAPH_EXPIRY_BUFFER_MS
      ) {
        return cachedAccessToken;
      }

      const body = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: options.clientId,
        refresh_token: currentRefreshToken,
        scope: MS_GRAPH_TOKEN_SCOPE,
      });

      const response = await fetchImpl(tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      if (!response.ok) {
        throw new Error(
          `Microsoft Graph OAuth token refresh failed with status ${String(response.status)}`,
        );
      }

      const parsed = MsGraphTokenResponseSchema.parse(await response.json());
      cachedAccessToken = parsed.access_token;
      expiresAtMs = now() + parsed.expires_in * 1000;
      if (parsed.refresh_token !== undefined) {
        currentRefreshToken = parsed.refresh_token;
      }
      return cachedAccessToken;
    },
  };
}
