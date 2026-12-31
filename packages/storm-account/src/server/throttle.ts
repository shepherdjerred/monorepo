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

  /** Whether the caller may act now. This records nothing. */
  allows(caller: string, now: number): boolean {
    return this.#after(caller, now) - now <= this.#burst * this.#seconds;
  }

  /** Counts one act that was allowed. */
  record(caller: string, now: number): void {
    const next = this.#after(caller, now);
    this.#fullAt.delete(caller);
    for (const [other, fullAt] of this.#fullAt) {
      if (fullAt > now && this.#fullAt.size < this.#maxCallers) break;
      this.#fullAt.delete(other);
    }
    this.#fullAt.set(caller, next);
  }

  /** When the caller's full burst would be available again after one more act. */
  #after(caller: string, now: number): number {
    return Math.max(this.#fullAt.get(caller) ?? now, now) + this.#seconds;
  }
}

/**
 * Limits trips to Discord. Everyone together has a limit, or Discord would block
 * us for a while. Each visitor also has one for each network they could be moving
 * around in: an address or IPv6 /64, then its /56 and /48, which a home connection
 * can also be given.
 *
 * A wider network may do more, so one person cannot use up a neighbour's share.
 * None may take more than a quarter of the rate that everyone shares. They
 * remember at most 10,000 networks between them.
 */
export class TripThrottle {
  readonly #inTotal = new Throttle({ burst: 30, seconds: 1, maxCallers: 1 });
  readonly #widths = [
    new Throttle({ burst: 10, seconds: 10, maxCallers: 6000 }),
    new Throttle({ burst: 15, seconds: 8, maxCallers: 2000 }),
    new Throttle({ burst: 20, seconds: 4, maxCallers: 2000 }),
  ];

  /**
   * `networks` is narrowest first. A refused trip counts against nobody, so
   * trying again cannot use up anyone's room or push them out of memory.
   */
  take(networks: readonly string[], now: number): boolean {
    const limits: [Throttle, string][] = [[this.#inTotal, "everyone"]];
    for (const [index, network] of networks.entries()) {
      const width = this.#widths[index];
      if (width !== undefined) limits.push([width, network]);
    }
    if (!limits.every(([limit, caller]) => limit.allows(caller, now)))
      return false;
    for (const [limit, caller] of limits) limit.record(caller, now);
    return true;
  }
}

const parts = (text: string) => (text === "" ? [] : text.split(":"));

/**
 * The visitor's networks for `TripThrottle`. Never log or store them.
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
