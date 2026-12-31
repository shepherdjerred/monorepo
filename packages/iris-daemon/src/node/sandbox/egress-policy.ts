import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import os from "node:os";
import { SANDBOX_TAILNET_SITES } from "#src/config/sandbox-sites.ts";

/**
 * What sandboxed commands may reach: the public internet, and nothing that
 * trusts this Mac for being on the tailnet or the home network.
 */

const PRIVATE_RANGES = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10", // Tailscale
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::/127", // unspecified and loopback
  "64:ff9b::/96", // NAT64, which can wrap a private IPv4 address
  "64:ff9b:1::/48",
  "2002::/16", // 6to4, same reason
  "fc00::/7", // unique local, including Tailscale
  "fe80::/10",
  "ff00::/8",
] as const;

const PRIVATE_SUFFIXES = [
  ".ts.net",
  ".local",
  ".localhost",
  ".internal",
  ".home.arpa",
  ".lan",
];

export type EgressDecision =
  | { readonly ok: true; readonly addresses: readonly string[] }
  | { readonly ok: false; readonly reason: string };

export type ResolveHost = (host: string) => Promise<readonly string[]>;

function interfaceSubnets(): readonly string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .flatMap((address) => (address.cidr === null ? [] : [address.cidr]));
}

/** The home network can use public IPv6 addresses, so local subnets are read from the host. */
export function createPrivateAddressList(
  localCidrs: readonly string[] = interfaceSubnets(),
): BlockList {
  const list = new BlockList();
  for (const cidr of [...PRIVATE_RANGES, ...localCidrs]) {
    const [net = "", prefix = ""] = cidr.split("/");
    const address = net.split("%")[0] ?? "";
    const family = isIP(address);
    if (family === 0) continue;
    list.addSubnet(address, Number(prefix), family === 4 ? "ipv4" : "ipv6");
  }
  return list;
}

function isPrivateAddress(address: string, list: BlockList): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(address)?.[1];
  if (mapped !== undefined) return list.check(mapped, "ipv4");
  const family = isIP(address);
  // The hexadecimal spelling of a mapped address has no public use.
  if (family === 6 && /^::ffff:/iu.test(address)) return true;
  if (family === 0) return true;
  return list.check(address, family === 4 ? "ipv4" : "ipv6");
}

const resolveWithSystem: ResolveHost = async (host) => {
  const found = await lookup(host, { all: true, order: "verbatim" });
  return found.map((entry) => entry.address);
};

async function resolveOrNone(
  host: string,
  resolve: ResolveHost,
): Promise<readonly string[]> {
  try {
    return await resolve(host);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`iris-daemon egress lookup failed: ${detail}\n`);
    return [];
  }
}

function isPrivateName(host: string): boolean {
  return (
    !host.includes(".") ||
    PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))
  );
}

function privateReason(host: string): string {
  return `${host} is on the tailnet, the home network, or this Mac. Use its own tool (for example ha, mc, discord, tracker, feeds or finance) instead of a direct request.`;
}

/**
 * Checks a destination and returns the addresses that were checked. Callers
 * connect to those, never to the name again, so a second DNS answer can't
 * point somewhere else.
 */
export async function decideEgress(
  rawHost: string,
  port: number,
  options: {
    readonly privateAddresses?: BlockList;
    readonly resolve?: ResolveHost;
  } = {},
): Promise<EgressDecision> {
  const host = rawHost
    .toLowerCase()
    .replaceAll(/^\[|\]$/gu, "")
    .replace(/\.$/u, "");
  if (host === "" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return { ok: false, reason: "Invalid destination" };
  }
  const list = options.privateAddresses ?? createPrivateAddressList();
  if (isIP(host) !== 0) {
    return isPrivateAddress(host, list)
      ? { ok: false, reason: privateReason(host) }
      : { ok: true, addresses: [host] };
  }
  const siteAllowed = SANDBOX_TAILNET_SITES.has(`${host}:${String(port)}`);
  if (!siteAllowed && isPrivateName(host)) {
    return { ok: false, reason: privateReason(host) };
  }
  const addresses = await resolveOrNone(
    host,
    options.resolve ?? resolveWithSystem,
  );
  if (addresses.length === 0) {
    return { ok: false, reason: `Could not resolve ${host}` };
  }
  // One private answer is enough to refuse: a public name must not lead home.
  return !siteAllowed &&
    addresses.some((address) => isPrivateAddress(address, list))
    ? { ok: false, reason: privateReason(host) }
    : { ok: true, addresses };
}
