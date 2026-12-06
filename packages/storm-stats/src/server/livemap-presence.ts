import { createHmac } from "node:crypto";
import { z } from "zod";
import { PlayerUuidSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";

export const DEFAULT_LIVEMAP_PRESENCE_TTL_MS = 120_000;
const DAY_MS = 86_400_000;
const IPV4_PATTERN = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/u;
const HEX_GROUP_PATTERN = /^[0-9a-f]{1,4}$/iu;
const IPV6_CHARS_PATTERN = /^[0-9a-f:.]+$/iu;
const DEV_CORS_ORIGIN_PATTERN =
  /^http:\/\/(?:localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/u;

const ALLOWED_PROD_LIVEMAP_ORIGINS = new Set<string>([
  "https://bluemap.ts-mc.net",
  "https://livemap.ts-mc.net",
]);

export const LiveMapPresenceEntrySchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string().min(1).max(32),
  ipHash: z.string().regex(/^[0-9a-f]{64}$/u),
});

export type LiveMapPresenceEntry = z.infer<typeof LiveMapPresenceEntrySchema>;

export const LiveMapPresencePayloadSchema = z.strictObject({
  players: z.array(LiveMapPresenceEntrySchema).max(500),
});

export type LiveMapPresencePayload = z.infer<
  typeof LiveMapPresencePayloadSchema
>;

export type LiveMapLocateMatch = {
  readonly uuid: string;
  readonly name: string;
};

type Ipv4Octets = readonly [number, number, number, number];

function parseIpv4Octets(literal: string): Ipv4Octets | null {
  if (!IPV4_PATTERN.test(literal)) {
    return null;
  }
  const parts = literal.split(".");
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  const c = Number(parts[2]);
  const d = Number(parts[3]);
  return a > 255 || b > 255 || c > 255 || d > 255 ? null : [a, b, c, d];
}

function isPublicIpv4(octets: Ipv4Octets): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) {
    return false;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return false;
  }
  if (a === 169 && b === 254) {
    return false;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return false;
  }
  if (a === 192 && b === 168) {
    return false;
  }
  return a < 224 || a > 239;
}

function formatIpv4(octets: Ipv4Octets): string {
  return `${String(octets[0])}.${String(octets[1])}.${String(octets[2])}.${String(octets[3])}`;
}

function parseIpv6SegmentList(
  part: string,
  allowTrailingIpv4: boolean,
): number[] | null {
  if (part.length === 0) {
    return [];
  }
  const tokens = part.split(":");
  const out: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (allowTrailingIpv4 && i === tokens.length - 1 && token.includes(".")) {
      const octets = parseIpv4Octets(token);
      if (octets === null) {
        return null;
      }
      out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      continue;
    }
    if (!HEX_GROUP_PATTERN.test(token)) {
      return null;
    }
    out.push(Number.parseInt(token, 16));
  }
  return out;
}

function parseIpv6Hextets(literal: string): readonly number[] | null {
  if (!literal.includes(":") || !IPV6_CHARS_PATTERN.test(literal)) {
    return null;
  }
  const halves = literal.split("::");
  if (halves.length > 2) {
    return null;
  }
  if (halves.length === 1) {
    const groups = parseIpv6SegmentList(halves[0] ?? "", true);
    return groups !== null && groups.length === 8 ? groups : null;
  }
  const leftRaw = halves[0] ?? "";
  const rightRaw = halves[1] ?? "";
  if (leftRaw.startsWith(":") || rightRaw.endsWith(":")) {
    return null;
  }
  const left = parseIpv6SegmentList(leftRaw, false);
  const right = parseIpv6SegmentList(rightRaw, true);
  if (left === null || right === null) {
    return null;
  }
  const missingZeros = 8 - (left.length + right.length);
  return missingZeros < 1
    ? null
    : [
        ...left,
        ...Array.from<number>({ length: missingZeros }).fill(0),
        ...right,
      ];
}

function unwrapIpv4MappedIpv6(hextets: readonly number[]): Ipv4Octets | null {
  const isMapped =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xff_ff;
  if (!isMapped) {
    return null;
  }
  const h6 = hextets[6] ?? 0;
  const h7 = hextets[7] ?? 0;
  return [(h6 >> 8) & 0xff, h6 & 0xff, (h7 >> 8) & 0xff, h7 & 0xff];
}

function isPublicIpv6(hextets: readonly number[]): boolean {
  const h0 = hextets[0] ?? 0;
  const prefixZero = hextets.slice(0, 7).every((value) => value === 0);
  if (prefixZero && (hextets[7] === 0 || hextets[7] === 1)) {
    return false;
  }
  if ((h0 & 0xff_c0) === 0xfe_80 || (h0 & 0xff_c0) === 0xfe_c0) {
    return false;
  }
  if ((h0 & 0xff_00) === 0xff_00 || (h0 & 0xfe_00) === 0xfc_00) {
    return false;
  }
  return true;
}

function findLongestZeroRun(hextets: readonly number[]): {
  readonly start: number;
  readonly length: number;
} {
  let bestStart = -1;
  let bestLen = 0;
  let runStart = -1;
  let runLen = 0;
  for (const [i, value] of hextets.entries()) {
    if (value === 0) {
      if (runStart === -1) {
        runStart = i;
      }
      runLen += 1;
      if (runLen > bestLen) {
        bestStart = runStart;
        bestLen = runLen;
      }
    } else {
      runStart = -1;
      runLen = 0;
    }
  }
  return bestLen >= 2
    ? { start: bestStart, length: bestLen }
    : { start: -1, length: 0 };
}

function formatIpv6Canonical(hextets: readonly number[]): string {
  const { start, length } = findLongestZeroRun(hextets);
  if (start === -1) {
    return hextets.map((value) => value.toString(16)).join(":");
  }
  const left = hextets
    .slice(0, start)
    .map((value) => value.toString(16))
    .join(":");
  const right = hextets
    .slice(start + length)
    .map((value) => value.toString(16))
    .join(":");
  return `${left}::${right}`;
}

/**
 * Validates an IPv4 or IPv6 literal, normalizes it to its canonical RFC 5952 /
 * dotted-quad string (unwrapping IPv4-mapped IPv6), and rejects non-public
 * addresses matching the Minecraft plugin's `ClientAddresses.java` rules.
 */
export function isCanonicalPublicIp(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!trimmed.includes(":")) {
    const octets = parseIpv4Octets(trimmed);
    return octets !== null && isPublicIpv4(octets) ? formatIpv4(octets) : null;
  }
  const hextets = parseIpv6Hextets(trimmed);
  if (hextets === null) {
    return null;
  }
  const mappedIpv4 = unwrapIpv4MappedIpv6(hextets);
  if (mappedIpv4 !== null) {
    return isPublicIpv4(mappedIpv4) ? formatIpv4(mappedIpv4) : null;
  }
  return isPublicIpv6(hextets) ? formatIpv6Canonical(hextets) : null;
}

export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function computeLiveMapIpHash(
  secret: string,
  canonicalIp: string,
  utcDate: string,
): string {
  return createHmac("sha256", `${secret}:${utcDate}`)
    .update(canonicalIp, "utf8")
    .digest("hex");
}

function isLocalhostHost(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined) {
    return false;
  }
  const lower = hostHeader.trim().toLowerCase();
  return (
    lower === "localhost" ||
    lower.startsWith("localhost:") ||
    lower === "127.0.0.1" ||
    lower.startsWith("127.0.0.1:")
  );
}

function isAllowedDevOrigin(origin: string): boolean {
  const match = DEV_CORS_ORIGIN_PATTERN.exec(origin);
  if (match === null) {
    return false;
  }
  const portRaw = match[1];
  if (portRaw === undefined) {
    return true;
  }
  const port = Number(portRaw);
  return Number.isInteger(port) && port >= 1 && port <= 65_535;
}

export function resolveLiveMapCorsOrigin(
  origin: string | undefined,
  requestHost: string | undefined,
  allowDevCors: boolean,
): string | null {
  if (origin === undefined || origin.length === 0) {
    return null;
  }
  if (ALLOWED_PROD_LIVEMAP_ORIGINS.has(origin)) {
    return origin;
  }
  if (
    (allowDevCors || isLocalhostHost(requestHost)) &&
    isAllowedDevOrigin(origin)
  ) {
    return origin;
  }
  return null;
}

/**
 * Strictly in-memory presence cache mapping ephemeral daily HMAC-SHA256 hashes
 * of public client IPs to currently online players. Never persisted to SQLite
 * and never logs IPs or hashes.
 */
export class LiveMapPresenceCache {
  private readonly ttlMs: number;
  private updatedAtMs: number | null = null;
  private byIpHash = new Map<string, readonly LiveMapLocateMatch[]>();

  constructor(ttlMs: number = DEFAULT_LIVEMAP_PRESENCE_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  replace(
    entries: readonly LiveMapPresenceEntry[],
    nowMs: number = Date.now(),
  ): void {
    const next = new Map<string, LiveMapLocateMatch[]>();
    const seenByHash = new Map<string, Set<string>>();
    for (const entry of entries) {
      let seenUuids = seenByHash.get(entry.ipHash);
      if (seenUuids === undefined) {
        seenUuids = new Set<string>();
        seenByHash.set(entry.ipHash, seenUuids);
      }
      if (seenUuids.has(entry.uuid)) {
        continue;
      }
      seenUuids.add(entry.uuid);
      let bucket = next.get(entry.ipHash);
      if (bucket === undefined) {
        bucket = [];
        next.set(entry.ipHash, bucket);
      }
      bucket.push({ uuid: entry.uuid, name: entry.name });
    }
    this.byIpHash = next;
    this.updatedAtMs = nowMs;
  }

  matchIp(
    secret: string,
    rawIp: string | undefined,
    nowDate: Date = new Date(),
  ): readonly LiveMapLocateMatch[] {
    if (
      rawIp === undefined ||
      this.updatedAtMs === null ||
      secret.length === 0
    ) {
      return [];
    }
    if (nowDate.getTime() - this.updatedAtMs > this.ttlMs) {
      return [];
    }
    const canonicalIp = isCanonicalPublicIp(rawIp);
    if (canonicalIp === null) {
      return [];
    }

    const todayHash = computeLiveMapIpHash(
      secret,
      canonicalIp,
      formatUtcDate(nowDate),
    );
    const yesterdayHash = computeLiveMapIpHash(
      secret,
      canonicalIp,
      formatUtcDate(new Date(nowDate.getTime() - DAY_MS)),
    );

    const matches: LiveMapLocateMatch[] = [];
    const seenUuids = new Set<string>();
    for (const hash of [todayHash, yesterdayHash]) {
      const bucket = this.byIpHash.get(hash);
      if (bucket === undefined) {
        continue;
      }
      for (const player of bucket) {
        if (!seenUuids.has(player.uuid)) {
          seenUuids.add(player.uuid);
          matches.push(player);
        }
      }
    }
    return matches;
  }
}
