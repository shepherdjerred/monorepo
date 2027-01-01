import { BlockList, isIP } from "node:net";

export type NormalizedIpEndpoint = {
  readonly address: string;
  readonly family: "ipv4" | "ipv6";
};

const DEFAULT_FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
]);

const DEFAULT_FORBIDDEN_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".cluster.local",
  ".home.arpa",
] as const;

const BLOCKED_IPV4_CIDRS: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

/**
 * Private, reserved, and IPv4-embedding IPv6 ranges.
 * IPv4-mapped addresses (`::ffff:0:0/96`) are unwrapped and checked against the
 * IPv4 blocklist so public mapped addresses remain allowed while private ones
 * (e.g. `::ffff:127.0.0.1`, `::ffff:7f00:1`) are blocked.
 */
const BLOCKED_IPV6_CIDRS: readonly (readonly [string, number])[] = [
  ["::", 96],
  ["64:ff9b::", 32],
  ["100::", 64],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];

function createPrivateBlockList(): BlockList {
  const list = new BlockList();
  for (const [net, prefix] of BLOCKED_IPV4_CIDRS) {
    list.addSubnet(net, prefix, "ipv4");
  }
  for (const [net, prefix] of BLOCKED_IPV6_CIDRS) {
    list.addSubnet(net, prefix, "ipv6");
  }
  return list;
}

const PRIVATE_BLOCK_LIST = createPrivateBlockList();

export function stripBracketsAndZone(raw: string): string {
  const trimmed = raw.trim();
  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  const zoneIndex = unbracketed.indexOf("%");
  return zoneIndex === -1 ? unbracketed : unbracketed.slice(0, zoneIndex);
}

function parseDottedIpv4Tail(
  token: string,
): readonly [number, number] | undefined {
  const octets = token.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return undefined;
  }
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  return [(a << 8) | b, (c << 8) | d];
}

function parseIpv6Segment(part: string): number[] | undefined {
  if (part === "") return [];
  const tokens = part.split(":");
  const groups: number[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (token.includes(".")) {
      if (index !== tokens.length - 1) return undefined;
      const pair = parseDottedIpv4Tail(token);
      if (pair === undefined) return undefined;
      groups.push(pair[0], pair[1]);
    } else {
      if (!/^[0-9a-f]{1,4}$/u.test(token)) return undefined;
      groups.push(Number.parseInt(token, 16));
    }
  }
  return groups;
}

function parseIpv6Groups(ip: string): number[] | undefined {
  const lower = ip.toLowerCase();
  const [headPart, tailPart, extra] = lower.split("::");
  if (extra !== undefined) return undefined;
  const head = parseIpv6Segment(headPart ?? "");
  if (head === undefined) return undefined;
  if (tailPart === undefined) {
    return head.length === 8 ? head : undefined;
  }
  const tail = parseIpv6Segment(tailPart);
  if (tail === undefined) return undefined;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return undefined;
  return [...head, ...Array.from<number>({ length: missing }).fill(0), ...tail];
}

function extractMappedIpv4(ipv6: string): string | undefined {
  const groups = parseIpv6Groups(ipv6);
  if (groups?.length !== 8) return undefined;
  const isMapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xff_ff;
  if (!isMapped) return undefined;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return `${String(high >> 8)}.${String(high & 0xff)}.${String(low >> 8)}.${String(low & 0xff)}`;
}

/**
 * Normalize an IP literal (stripping IPv6 brackets/zone IDs and unwrapping
 * IPv4-mapped IPv6 addresses in either dotted or hexadecimal form).
 * Returns `undefined` for non-IP strings.
 */
export function resolveNormalizedIp(
  raw: string,
): NormalizedIpEndpoint | undefined {
  const bare = stripBracketsAndZone(raw);
  const version = isIP(bare);
  if (version === 4) {
    return { address: bare, family: "ipv4" };
  }
  if (version === 6) {
    const mappedIpv4 = extractMappedIpv4(bare);
    return mappedIpv4 === undefined
      ? { address: bare, family: "ipv6" }
      : { address: mappedIpv4, family: "ipv4" };
  }
  return undefined;
}

/**
 * Fail-closed check for whether an IP string is private, loopback, link-local,
 * CGNAT/Tailscale, cloud metadata, multicast, reserved, or not a valid IP.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const endpoint = resolveNormalizedIp(ip);
  return (
    endpoint === undefined ||
    PRIVATE_BLOCK_LIST.check(endpoint.address, endpoint.family)
  );
}

/**
 * Check whether a hostname targets localhost, cloud metadata, or an internal
 * local/cluster domain suffix.
 */
export function isForbiddenHostname(
  hostname: string,
  extraSuffixes?: readonly string[],
): boolean {
  const normalized = hostname.toLowerCase().replaceAll(/\.+$/gu, "");
  if (normalized.length === 0 || DEFAULT_FORBIDDEN_HOSTNAMES.has(normalized)) {
    return true;
  }
  if (
    DEFAULT_FORBIDDEN_HOST_SUFFIXES.some((suffix) =>
      normalized.endsWith(suffix),
    )
  ) {
    return true;
  }
  return extraSuffixes?.some((suffix) => normalized.endsWith(suffix)) ?? false;
}

export function isIpLiteralHost(hostname: string): boolean {
  const bare = stripBracketsAndZone(hostname);
  return isIP(bare) !== 0 || bare.includes(":") || /^[\d.]+$/u.test(bare);
}
