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
  | {
      readonly ok: false;
      readonly reason: string;
      /** Set when it is a homelab site, which a person can allow. */
      readonly site?: {
        readonly host: string;
        readonly addresses: readonly string[];
      };
    };

export type ResolveHost = (host: string) => Promise<readonly string[]>;

function interfaceSubnets(): readonly string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .flatMap((address) => (address.cidr === null ? [] : [address.cidr]));
}

/** Where Tailscale puts every device and service. */
const TAILNET = new BlockList();
TAILNET.addSubnet("100.64.0.0", 10, "ipv4");
TAILNET.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

function ownAddresses(): readonly string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .map(({ address }) => address);
}

/** A tailnet address of another machine. This Mac's own sites can approve things. */
function isOtherTailnetAddress(
  address: string,
  own: readonly string[],
): boolean {
  const family = isIP(address) === 6 ? "ipv6" : "ipv4";
  // A mapped IPv4 address would match the range but not this Mac's own list.
  if (/^::ffff:/iu.test(address)) return false;
  return TAILNET.check(address, family) && !own.includes(address);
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

type EgressOptions = {
  readonly privateAddresses?: BlockList;
  readonly resolve?: ResolveHost;
  readonly ownAddresses?: readonly string[];
};

function judgeName(
  host: string,
  port: number,
  addresses: readonly string[],
  options: EgressOptions,
): EgressDecision {
  const list = options.privateAddresses ?? createPrivateAddressList();
  const namedPrivate = isPrivateName(host);
  if (addresses.length === 0) {
    return {
      ok: false,
      reason: namedPrivate ? privateReason(host) : `Could not resolve ${host}`,
    };
  }
  if (SANDBOX_TAILNET_SITES.has(`${host}:${String(port)}`)) {
    return { ok: true, addresses };
  }
  // One private answer is enough to refuse: a public name must not lead home.
  if (
    !namedPrivate &&
    !addresses.some((address) => isPrivateAddress(address, list))
  ) {
    return { ok: true, addresses };
  }
  const own = options.ownAddresses ?? ownAddresses();
  // HTTPS only, so this can never become SSH to another machine.
  return port === 443 &&
    addresses.every((address) => isOtherTailnetAddress(address, own))
    ? {
        ok: false,
        reason: `${host} is a homelab site. Use its own tool if it has one. If not, ask for it with iris-approve and {"site": "${host}"}.`,
        site: { host, addresses },
      }
    : { ok: false, reason: privateReason(host) };
}

/**
 * Checks a destination and returns the addresses that were checked. Callers
 * connect to those, never to the name again, so a second DNS answer can't
 * point somewhere else.
 */
export async function decideEgress(
  rawHost: string,
  port: number,
  options: EgressOptions = {},
): Promise<EgressDecision> {
  const host = rawHost
    .toLowerCase()
    .replaceAll(/^\[|\]$/gu, "")
    .replace(/\.$/u, "");
  if (host === "" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return { ok: false, reason: "Invalid destination" };
  }
  if (isIP(host) !== 0) {
    const list = options.privateAddresses ?? createPrivateAddressList();
    return isPrivateAddress(host, list)
      ? { ok: false, reason: privateReason(host) }
      : { ok: true, addresses: [host] };
  }
  const addresses = await resolveOrNone(
    host,
    options.resolve ?? resolveWithSystem,
  );
  return judgeName(host, port, addresses, options);
}
