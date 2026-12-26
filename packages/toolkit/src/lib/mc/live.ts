import type { ParseArgsOptionsConfig } from "node:util";
import type { LiveWriteFlags } from "@shepherdjerred/mc-harness/protocol/live.ts";

/** Flags every target command accepts; the daemon enforces them for `--target live`. */
export const LIVE_WRITE_OPTIONS = {
  reason: { type: "string" },
  "allow-players": { type: "boolean", default: false },
  "allow-protected": { type: "boolean", default: false },
  "confirm-dangerous": { type: "boolean", default: false },
} as const satisfies ParseArgsOptionsConfig;

export type LiveWriteValues = {
  reason?: string | undefined;
  "allow-players"?: boolean | undefined;
  "allow-protected"?: boolean | undefined;
  "confirm-dangerous"?: boolean | undefined;
};

export function liveWriteFlags(values: LiveWriteValues): LiveWriteFlags {
  return {
    reason: values.reason,
    allowPlayers: values["allow-players"] === true,
    allowProtected: values["allow-protected"] === true,
    confirmDangerous: values["confirm-dangerous"] === true,
  };
}

const UNIT_MS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** `--since 1d|6h|30m` (relative to now) or an ISO timestamp. */
export function parseSince(raw: string, now: Date): Date {
  const relative = /^(\d+)([mhd])$/u.exec(raw.trim());
  if (relative !== null) {
    const amount = Number(relative[1]);
    const unit = UNIT_MS[relative[2] ?? ""] ?? 0;
    return new Date(now.getTime() - amount * unit);
  }
  const absolute = Date.parse(raw);
  if (Number.isFinite(absolute)) {
    return new Date(absolute);
  }
  throw new Error(
    `--since must look like 1d, 6h, 30m or an ISO timestamp, got "${raw}"`,
  );
}
