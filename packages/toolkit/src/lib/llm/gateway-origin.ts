import { DEFAULT_GATEWAY_ADMIN_URL } from "./proxy-env.ts";

/**
 * Only the real gateway, over HTTPS, may receive a gateway token. `sync-ca
 * --url` and the config file accept any URL, because fetching a CA certificate
 * needs no credential.
 */
export function isTrustedGatewayOrigin(adminUrl: string): boolean {
  return (
    URL.canParse(adminUrl) &&
    new URL(adminUrl).origin === new URL(DEFAULT_GATEWAY_ADMIN_URL).origin
  );
}

/** For commands someone ran: names the refused origin, never its credentials. */
export function assertTrustedGatewayOrigin(adminUrl: string): void {
  if (isTrustedGatewayOrigin(adminUrl)) return;
  const origin = URL.canParse(adminUrl)
    ? new URL(adminUrl).origin
    : "an invalid URL";
  throw new Error(
    `Refusing to send the LLM gateway admin token to ${origin}; only ${DEFAULT_GATEWAY_ADMIN_URL} may receive it. Fix adminUrl with \`toolkit llm proxy enable --admin-url ${DEFAULT_GATEWAY_ADMIN_URL}\`.`,
  );
}

/** The only origin the admin token may go to. Throws for any other URL. */
export function trustedGatewayOrigin(adminUrl: string): string {
  assertTrustedGatewayOrigin(adminUrl);
  return DEFAULT_GATEWAY_ADMIN_URL;
}
