import { BlockList, isIP } from "node:net";

/** Private and special-purpose ranges a story link must never reach. */
const BLOCKED_IPV4 =
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3";
/** The last two can carry a private IPv4 address inside them. */
const BLOCKED_IPV6 = "::/96 fc00::/7 fe80::/10 ff00::/8 64:ff9b::/32 2002::/16";

const blockList = new BlockList();
for (const [ranges, family] of [
  [BLOCKED_IPV4, "ipv4"],
  [BLOCKED_IPV6, "ipv6"],
] as const) {
  for (const range of ranges.split(" ")) {
    const [network = "", prefix] = range.split("/");
    blockList.addSubnet(network, Number(prefix), family);
  }
}

/** Anything that is not a plain public address counts as blocked. */
export function checkBlockedIpAddress(ip: string): boolean {
  const address = ip
    .trim()
    .replace(/^\[(.*)\]$/u, "$1")
    .replace(/%.*$/u, "");
  const version = isIP(address);
  if (version === 0) return true;
  return blockList.check(address, version === 4 ? "ipv4" : "ipv6");
}

export function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/u, "");
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  );
}

export function isIpLiteralHost(hostname: string): boolean {
  const stripped =
    hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1)
      : hostname;
  return stripped.includes(":") || /^[\d.]+$/u.test(stripped);
}
