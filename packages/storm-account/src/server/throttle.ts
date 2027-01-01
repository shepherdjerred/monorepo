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
 * Limits each network a visitor could be moving around in: an address or IPv6
 * /64, then its /56 and /48, which a home connection can also be given. A wider
 * network may do more, so one person cannot use up a neighbour's share. It
 * remembers at most 10,000 networks.
 */
export class NetworkThrottle {
  readonly #widths = [
    new Throttle({ burst: 10, seconds: 10, maxCallers: 6000 }),
    new Throttle({ burst: 15, seconds: 8, maxCallers: 2000 }),
    new Throttle({ burst: 20, seconds: 4, maxCallers: 2000 }),
  ];

  /** `networks` is narrowest first. This records nothing. */
  allows(networks: readonly string[], now: number): boolean {
    return this.#pairs(networks).every(([width, network]) =>
      width.allows(network, now),
    );
  }

  /** Counts one act that was allowed. */
  record(networks: readonly string[], now: number): void {
    for (const [width, network] of this.#pairs(networks))
      width.record(network, now);
  }

  /** Counts an act and returns true, or refuses it. */
  take(networks: readonly string[], now: number): boolean {
    if (!this.allows(networks, now)) return false;
    this.record(networks, now);
    return true;
  }

  #pairs(networks: readonly string[]): [Throttle, string][] {
    return networks.flatMap((network, index): [Throttle, string][] => {
      const width = this.#widths[index];
      return width === undefined ? [] : [[width, network]];
    });
  }
}

/**
 * Limits trips to Discord. Everyone together has a limit, or Discord would block
 * us for a while. No network may take more than a quarter of it.
 */
export class TripThrottle {
  readonly #inTotal = new Throttle({ burst: 30, seconds: 1, maxCallers: 1 });
  readonly #networks = new NetworkThrottle();

  /**
   * `networks` is narrowest first. A refused trip counts against nobody, so
   * trying again cannot use up anyone's room or push them out of memory.
   */
  take(networks: readonly string[], now: number): boolean {
    if (
      !this.#inTotal.allows("everyone", now) ||
      !this.#networks.allows(networks, now)
    )
      return false;
    this.#inTotal.record("everyone", now);
    this.#networks.record(networks, now);
    return true;
  }
}

/**
 * Limits tries at typed codes. A limit for everyone together would let someone
 * with many networks lock everyone out. So when there are more than ten tries a
 * second, each network gets only three in five minutes until that stops.
 */
export class GuessThrottle {
  readonly #inTotal = new Throttle({ burst: 50, seconds: 0.1, maxCallers: 1 });
  readonly #networks = new NetworkThrottle();
  /** By the widest network, so moving around inside one does not help. */
  readonly #recent = new Throttle({
    burst: 3,
    seconds: 100,
    maxCallers: 10_000,
  });

  /** How many networks it remembers for a slow-down. */
  get size(): number {
    return this.#recent.size;
  }

  /** Counts a try and returns true, or refuses it. `networks` is narrowest first. */
  take(networks: readonly string[], now: number): boolean {
    const widest = networks.at(-1) ?? "unknown";
    const calm = this.#inTotal.allows("everyone", now);
    const fresh = this.#recent.allows(widest, now);
    if (!this.#networks.allows(networks, now) || !(calm || fresh)) return false;
    this.#networks.record(networks, now);
    // Counting beyond a full limit would make it last long after a flood.
    if (calm) this.#inTotal.record("everyone", now);
    if (fresh) this.#recent.record(widest, now);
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
