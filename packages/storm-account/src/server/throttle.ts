import { isIP } from "node:net";
import type { Context } from "hono";

/** Enough for everyone who is trying at once. Beyond it, the oldest is dropped. */
const MAX_CALLERS = 10_000;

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
    maxCallers = MAX_CALLERS,
  }: {
    burst: number;
    seconds: number;
    maxCallers?: number;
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

const parts = (text: string) => (text === "" ? [] : text.split(":"));

/**
 * The visitor's network, for a limit. Never log or store it.
 *
 * Only `CF-Connecting-IP` counts. Cloudflare replaces it on every request, and
 * the network policy lets the public in only through its tunnel. A visitor can
 * set `X-Forwarded-For`. An IPv6 home gets a whole /64, so that is one network.
 * Requests without a readable address share one limit.
 */
export function networkOf(c: Context): string {
  const address = c.req.header("CF-Connecting-IP") ?? "";
  if (isIP(address) === 4) return address;
  const url = `http://[${address}]`;
  if (isIP(address) !== 6 || !URL.canParse(url)) return "unknown";
  // The host has one spelling, with at most one run of zeros left out.
  const [start = "", end] = new URL(url).hostname.slice(1, -1).split("::");
  const first = parts(start);
  const last = parts(end ?? "");
  const zeros = Array.from(
    { length: 8 - first.length - last.length },
    () => "0",
  );
  return [...first, ...zeros, ...last].slice(0, 4).join(":");
}
