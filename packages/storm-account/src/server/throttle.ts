import { isIP } from "node:net";
import type { Context } from "hono";

/**
 * Lets each caller act `burst` times at once, and once more every `seconds`. It
 * remembers a caller only until all of that is available again.
 */
export class Throttle {
  /** When each caller's full burst is available again, least recent first. */
  readonly #fullAt = new Map<string, number>();
  readonly #burst: number;
  readonly #seconds: number;
  readonly #maxCallers: number;

  constructor({
    burst,
    seconds,
    maxCallers,
  }: {
    burst: number;
    seconds: number;
    /** Beyond this, the least recent is forgotten. */
    maxCallers: number;
  }) {
    this.#burst = burst;
    this.#seconds = seconds;
    this.#maxCallers = maxCallers;
  }

  /** How many callers it remembers. */
  get size(): number {
    return this.#fullAt.size;
  }

  take(caller: string, now: number): boolean {
    const was = this.#fullAt.get(caller) ?? now;
    const next = Math.max(was, now) + this.#seconds;
    const allowed = next - now <= this.#burst * this.#seconds;
    this.#fullAt.delete(caller);
    for (const [other, fullAt] of this.#fullAt) {
      if (fullAt > now && this.#fullAt.size < this.#maxCallers) break;
      this.#fullAt.delete(other);
    }
    this.#fullAt.set(caller, allowed ? next : was);
    return allowed;
  }
}

/**
 * Limits one visitor by each network they could be moving around in: an address
 * or IPv6 /64, then its /56 and /48, which a home connection can also be given.
 *
 * A wider network may do more, so one person cannot use up a neighbour's share.
 * None may take more than a quarter of the
 * rate that everyone shares. They remember at most
 * 10,000 networks between them.
 */
export class NetworkThrottle {
  readonly #widths = [
    new Throttle({ burst: 10, seconds: 10, maxCallers: 6000 }),
    new Throttle({ burst: 15, seconds: 8, maxCallers: 2000 }),
    new Throttle({ burst: 20, seconds: 4, maxCallers: 2000 }),
  ];

  /** `networks` is narrowest first. A refusal does not count against the wider. */
  take(networks: readonly string[], now: number): boolean {
    return this.#widths.every((width, index) => {
      const network = networks[index];
      return network === undefined || width.take(network, now);
    });
  }
}

const parts = (text: string) => (text === "" ? [] : text.split(":"));

/**
 * The visitor's networks for `NetworkThrottle`. Never log or store them.
 *
 * Only `CF-Connecting-IP` counts. Cloudflare replaces it on every request, and
 * the network policy lets the public in only through its tunnel. A visitor can
 * set `X-Forwarded-For`. Requests without a readable address share one limit.
 */
export function networksOf(c: Context): string[] {
  const address = c.req.header("CF-Connecting-IP") ?? "";
  if (isIP(address) === 4) return [address];
  const url = `http://[${address}]`;
  if (isIP(address) !== 6 || !URL.canParse(url)) return ["unknown"];
  // The host has one spelling, with at most one run of zeros left out.
  const [start = "", end] = new URL(url).hostname.slice(1, -1).split("::");
  const first = parts(start);
  const last = parts(end ?? "");
  const zeros = Array.from(
    { length: 8 - first.length - last.length },
    () => "0",
  );
  const all = [...first, ...zeros, ...last];
  const site = all.slice(0, 3).join(":");
  const subnet = all[3] ?? "0";
  return [
    `${site}:${subnet}`,
    `${site}:${(Number.parseInt(subnet, 16) >> 8).toString(16)}`,
    site,
  ];
}
