import { IsoTimestampSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  ServerHealthWindowSchema,
  type ServerHealthWindow,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";

export function parseHealthRoute(search: string) {
  const params = new URLSearchParams(search);
  const parsed = ServerHealthWindowSchema.safeParse(params.get("window"));
  const at = IsoTimestampSchema.safeParse(params.get("at"));
  return {
    kind: "server" as const,
    window: parsed.success ? parsed.data : ("24h" as const),
    ...(at.success ? { at: at.data } : {}),
  };
}

export function healthHref(window: ServerHealthWindow, at?: string): string {
  if (at !== undefined) {
    const params = new URLSearchParams({ window, at });
    return `/server?${params.toString()}`;
  }
  return window === "24h"
    ? "/server"
    : `/server?window=${encodeURIComponent(window)}`;
}
