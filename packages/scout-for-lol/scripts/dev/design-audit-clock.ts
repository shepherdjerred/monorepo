/**
 * Bun preload for the design-audit boot's backend and seed: the process clock
 * starts at `SCOUT_DESIGN_AUDIT_NOW` and ticks from there.
 *
 * The audit pins every browser to that instant (`tests/design-audit.spec.ts`),
 * so the server has to agree with it: the seed's recent games, the consumer
 * windows ("this week", "the last 90 days") and the live game's expiry are all
 * read from the server's clock. Left on the machine's clock, a golden taken on
 * one day would render differently on the next, and a run started on any other
 * day would see its seeded week as ancient history.
 *
 * It does nothing unless the audit's local boot is running with a pinned
 * instant, and `scripts/dev/dev-web.ts` loads it for that boot only.
 */

const pinned = Bun.env["SCOUT_DESIGN_AUDIT_NOW"];

if (
  pinned !== undefined &&
  pinned !== "" &&
  Bun.env["SCOUT_DESIGN_AUDIT_LOCAL_BOOT"] === "true"
) {
  const instant = Date.parse(pinned);
  if (Number.isNaN(instant)) {
    throw new TypeError(
      `SCOUT_DESIGN_AUDIT_NOW must be an ISO-8601 instant, received ${pinned}`,
    );
  }
  const offsetMs = instant - Date.now();
  const RealDate = Date;
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      const constructed: unknown = Reflect.construct(
        target,
        args.length === 0 ? [target.now() + offsetMs] : args,
        newTarget,
      );
      if (typeof constructed !== "object" || constructed === null) {
        throw new TypeError("Date did not construct an object");
      }
      return constructed;
    },
    get(target, property, receiver) {
      if (property === "now") return () => target.now() + offsetMs;
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
}
