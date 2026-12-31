/** Statements and budgets follow the owner's calendar, not UTC. */
const LEDGER_TIME_ZONE = "America/Los_Angeles";

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: LEDGER_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Midnight UTC of the ledger's current calendar day, as date columns store it. */
export function ledgerDay(now: Date): Date {
  return new Date(`${dayFormat.format(now)}T00:00:00.000Z`);
}
