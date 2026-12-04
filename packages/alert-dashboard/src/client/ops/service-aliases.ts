/**
 * Old or component service ids and the service page that covers them now.
 * The `/services/$id` route redirects an alias before the page loads, so a
 * bookmark keeps working.
 */
export const SERVICE_ALIASES: Readonly<Record<string, string>> = {
  woodpecker: "ci",
  turbo: "ci",
  cloudflare: "networking",
  tailscale: "networking",
  seaweedfs: "storage",
  zfs: "storage",
  prometheus: "observability",
  loki: "observability",
  tempo: "observability",
  grafana: "observability",
  pyroscope: "observability",
  alloy: "observability",
  argocd: "gitops",
  scout: "scout-for-lol",
  media: "streambot",
  postal: "outbound-mail",
  mail: "outbound-mail",
  bugsink: "errors",
};
