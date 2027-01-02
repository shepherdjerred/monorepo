import {
  buildClientProperties,
  buildDiscordRestHeaders,
  resolveLiveClientBuildNumber,
} from "@shepherdjerred/discord-user-gateway/fingerprint";

const ALLOWED_AUTH_URLS = new Set([
  "https://discord.com/api/v9/auth/login",
  "https://discord.com/api/v9/auth/mfa/totp",
]);

/** Use `@shepherdjerred/discord-user-gateway`'s live client fingerprint for Discord auth endpoints. */
export function discordAuthenticationTransport(
  api = "https://discord.com/api",
) {
  const baseApi = api.replace(/\/+$/, "");
  return {
    request: async (url: string, init: RequestInit): Promise<Response> => {
      if (
        !ALLOWED_AUTH_URLS.has(url) ||
        init.method !== "POST" ||
        typeof init.body !== "string"
      ) {
        throw new Error("Unsupported Discord authentication request");
      }
      const buildNumber = await resolveLiveClientBuildNumber();
      const properties = buildClientProperties(buildNumber);
      const headers = buildDiscordRestHeaders({
        properties,
        contentType: "application/json",
      });
      const targetUrl = url.replace("https://discord.com/api", baseApi);
      return await fetch(targetUrl, {
        method: "POST",
        headers,
        body: init.body,
        signal: AbortSignal.timeout(30_000),
      });
    },
    close: () => {
      /* stateless fetch transport */
    },
  };
}
