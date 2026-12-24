import { directCliReason, GATEWAY_PROXY_CLIS } from "./proxy-clis.ts";
import type { GatewayProxyStatus } from "./proxy-env.ts";

type DirectCli = { readonly cli: string; readonly reason: string };

/** Supported CLIs that bypass the proxy on this platform. */
export function directClis(platform?: NodeJS.Platform): readonly DirectCli[] {
  return GATEWAY_PROXY_CLIS.flatMap((cli) => {
    const reason = directCliReason(cli, platform);
    return reason === null ? [] : [{ cli, reason }];
  });
}

export function formatStatusText(
  status: GatewayProxyStatus,
  direct: readonly DirectCli[],
): string {
  const effectiveLabel = status.effectiveEnabled ? "enabled" : "disabled";
  const overrideNote =
    status.envOverrideUrl === null
      ? ""
      : ` (overridden by LLM_GATEWAY_PROXY_URL=${status.envOverrideUrl})`;
  const caCertState = status.ca.certExists
    ? status.ca.notAfter === null
      ? "present"
      : `present (valid to ${status.ca.notAfter})`
    : "missing (run `toolkit llm proxy sync-ca`)";
  const caBundleState = status.ca.bundleExists
    ? "present"
    : "missing (run `toolkit llm proxy sync-ca`)";
  return [
    `Gateway proxy: ${effectiveLabel}${overrideNote}`,
    `Proxy URL:     ${status.proxyUrl}`,
    `Caller host:   ${status.callerHost} (proxy URL username; the gateway's caller_host)`,
    `Admin URL:     ${status.adminUrl}`,
    `Config:        ${status.paths.configFile} (${status.configExists ? (status.enabled ? "enabled" : "disabled") : "not created"})`,
    `CA cert:       ${status.paths.caCert} (${caCertState})`,
    `CA bundle:     ${status.paths.caBundle} (${caBundleState})`,
    `CLIs:          ${status.supportedClis.join(", ")}`,
    ...direct.map(
      ({ cli, reason }) => `Not proxied:   ${cli} (goes direct: ${reason})`,
    ),
  ].join("\n");
}
