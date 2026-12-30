import { BlockList, isIP } from "node:net";
import type { z } from "zod";
import type { FetchLike } from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  ConnectorAuthError,
  ConnectorDriftError,
  ConnectorRateLimitError,
  parseWithDriftGuard,
} from "@shepherdjerred/finance/connectors/ports/types.ts";

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".cluster.local",
  ".home.arpa",
] as const;

const BLOCKED_IPV4_CIDRS = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
] as const;

const BLOCKED_IPV6_CIDRS = [
  "::/128",
  "::1/128",
  "64:ff9b::/32",
  "100::/64",
  "2002::/16",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
] as const;

const SSRF_IPV4_BLOCKLIST = (() => {
  const list = new BlockList();
  for (const cidr of BLOCKED_IPV4_CIDRS) {
    const [net = "", prefix] = cidr.split("/");
    list.addSubnet(net, Number(prefix), "ipv4");
  }
  return list;
})();

const SSRF_IPV6_BLOCKLIST = (() => {
  const list = new BlockList();
  for (const cidr of BLOCKED_IPV6_CIDRS) {
    const [net = "", prefix] = cidr.split("/");
    list.addSubnet(net, Number(prefix), "ipv6");
  }
  return list;
})();

function parseIpv6Segment(part: string): number[] | undefined {
  if (part === "") return [];
  const tokens = part.split(":");
  const groups: number[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (token.includes(".")) {
      if (index !== tokens.length - 1) return undefined;
      const octets = token.split(".").map(Number);
      if (
        octets.length !== 4 ||
        octets.some(
          (octet) => !Number.isInteger(octet) || octet < 0 || octet > 255,
        )
      ) {
        return undefined;
      }
      const [a = 0, b = 0, c = 0, d = 0] = octets;
      groups.push((a << 8) | b, (c << 8) | d);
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

export function isPrivateOrReservedIp(ip: string): boolean {
  const bareIp = ip
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1")
    .replace(/%.*$/u, "");
  const ipVersion = isIP(bareIp);
  if (ipVersion === 0) return false;
  if (ipVersion === 4) {
    return SSRF_IPV4_BLOCKLIST.check(bareIp, "ipv4");
  }
  const mappedIpv4 = extractMappedIpv4(bareIp);
  if (mappedIpv4 !== undefined) {
    return SSRF_IPV4_BLOCKLIST.check(mappedIpv4, "ipv4");
  }
  return SSRF_IPV6_BLOCKLIST.check(bareIp, "ipv6");
}

export function assertSafeHttpsUrl(params: {
  readonly rawUrl: string;
  readonly adapterKey: string;
  readonly endpoint: string;
}): URL {
  const { rawUrl, adapterKey, endpoint } = params;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey,
      endpoint,
      message: "Invalid connector URL",
    });
  }
  if (parsed.protocol !== "https:") {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey,
      endpoint,
      message: `Connector URL must use https:// scheme (got ${parsed.protocol})`,
    });
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/u, "");
  if (
    host === "" ||
    host === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey,
      endpoint,
      message: `Connector URL targets a forbidden host: ${parsed.hostname}`,
    });
  }
  const bareHost = host.replace(/^\[(.*)\]$/u, "$1").replace(/%.*$/u, "");
  if (isPrivateOrReservedIp(bareHost)) {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey,
      endpoint,
      message: `Connector URL targets a private or reserved IP address: ${bareHost}`,
    });
  }
  return parsed;
}

export function parseRetryAfterSeconds(
  header: string | null,
): number | undefined {
  if (header === null || header.trim() === "") {
    return undefined;
  }
  const asSeconds = Number(header.trim());
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.ceil(asSeconds);
  }
  const asDate = Date.parse(header);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, Math.ceil((asDate - Date.now()) / 1000));
  }
  return undefined;
}

export async function fetchAndParseJson<T>(params: {
  readonly fetchImpl: FetchLike;
  readonly url: string;
  readonly init?: RequestInit | undefined;
  readonly schema: z.ZodType<T>;
  readonly adapterKey: string;
  readonly endpoint: string;
}): Promise<T> {
  const response = await params.fetchImpl(params.url, params.init);

  if (response.status === 401 || response.status === 403) {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      message: `Authentication rejected with HTTP ${String(response.status)}`,
    });
  }

  if (response.status === 429) {
    throw new ConnectorRateLimitError("rate_limited", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      retryAfterSeconds: parseRetryAfterSeconds(
        response.headers.get("retry-after"),
      ),
      message: "Upstream API rate limit exceeded (HTTP 429)",
    });
  }

  if (!response.ok) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      message: `Unexpected HTTP ${String(response.status)} from upstream endpoint`,
    });
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch (error: unknown) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      message: `Failed to parse upstream JSON response: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  return parseWithDriftGuard(params.schema, rawJson, {
    adapterKey: params.adapterKey,
    endpoint: params.endpoint,
  });
}
