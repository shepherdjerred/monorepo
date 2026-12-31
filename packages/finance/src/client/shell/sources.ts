import type {
  SourceHealth,
  SourceStatus,
} from "@shepherdjerred/finance/server/types.ts";

export const STATUS_LABELS: Readonly<Record<SourceStatus, string>> = {
  connected: "Connected",
  stale: "Late",
  needs_login: "Signed out",
  failing: "Not working",
  not_configured: "Not set up",
};

export function needsAttention(source: SourceHealth): boolean {
  return source.status !== "connected" && source.status !== "not_configured";
}
