import { effective, type ClaimContext } from "./allowances.ts";
import type { Decision, Entry, Evidence, Perk } from "./types.ts";

export type Match = {
  evidence: Evidence;
  perk: Perk;
  confirmed: boolean;
  historic: boolean;
};

function manual(e: Entry, ctx: ClaimContext) {
  const id = ctx.versions[0]?.id;
  return ctx.decisions.find(
    (d) => d.perkId === id && (d.transactionId === e.id || d.creditId === e.id),
  );
}

const EXCLUDE =
  /\b(?:payment thank you|autopay|online payment|balance transfer|interest charge|cash advance|returned payment)\b/i;
const NON_SPEND =
  /\b(?:payments?|fees?|interest|transfers?|adjustments?|rewards?|cash back|credits?)\b/i;
const RETURN = /\b(?:refund|return|merchandise credit)\b/i;
function recognizes(regex: RegExp | undefined, entry: Entry) {
  return (
    regex?.test(entry.statement) === true ||
    regex?.test(entry.merchant) === true
  );
}
function spending(entry: Entry, confirmed: boolean): Evidence["role"] | null {
  const text = entry.statement + " " + entry.merchant;
  if (confirmed) return "purchase";
  if (entry.amount > 0) return RETURN.test(text) ? "purchase" : null;
  return NON_SPEND.test(text) || EXCLUDE.test(text) ? null : "purchase";
}

function classify(
  perk: Perk,
  entry: Entry,
  decision: Decision | undefined,
): Evidence["role"] | null {
  const confirmed = decision !== undefined;
  if (perk.kind === "threshold" && perk.purchase === undefined)
    return spending(entry, confirmed);
  if (recognizes(perk.credit, entry) || (confirmed && entry.amount > 0)) {
    if (entry.amount < 0) return "reversal";
    return perk.kind === "reward" ? "reward" : "credit";
  }
  if (entry.amount >= 0) return null;
  if (confirmed) return "purchase";
  if (EXCLUDE.test(entry.statement + " " + entry.merchant)) return null;
  if (
    recognizes(perk.purchase, entry) ||
    (entry.receipt !== "" && perk.purchase?.test(entry.receipt) === true)
  )
    return "purchase";
  return null;
}

function reasonFor(
  role: Evidence["role"],
  entry: Entry,
  perk: Perk,
  airline: string | undefined,
) {
  if (role === "reversal") return "Reversal of an issuer credit";
  if (role !== "purchase") return "Issuer description matches " + perk.name;
  if (perk.kind === "threshold") return "Spending toward the threshold";
  if (perk.id === "airline")
    return airline === undefined
      ? "Possible incidental. Confirm the selected airline"
      : "Possible incidental. Verify the charge was with " + airline;
  if (!recognizes(perk.purchase, entry)) return "Receipt matches " + perk.name;
  return "Merchant matches " + perk.name;
}

function recordDecision(evidence: Evidence, decision: Decision) {
  evidence.decisionId = decision.id;
  if (decision.action !== "link") return;
  const linkedId =
    evidence.id === decision.creditId
      ? decision.transactionId
      : decision.creditId;
  if (linkedId !== undefined) evidence.linkedId = linkedId;
}

function historicalVersion(ctx: ClaimContext, entry: Entry) {
  return (
    ctx.versions.find(
      (p) => recognizes(p.credit, entry) || recognizes(p.purchase, entry),
    ) ?? ctx.versions[0]
  );
}

function reservedForAnother(ctx: ClaimContext, perk: Perk, entry: Entry) {
  return ctx.decisions.some(
    (d) =>
      d.perkId !== perk.id &&
      (d.creditId === entry.id || d.transactionId === entry.id) &&
      d.action !== "reject",
  );
}

function recognize(entry: Entry, ctx: ClaimContext): Match | null {
  const decision = manual(entry, ctx);
  if (
    decision?.action === "reject" ||
    entry.amount === 0 ||
    ctx.claimed.has(entry.id)
  )
    return null;
  const active = ctx.versions.find((p) => effective(p, entry.date));
  const perk = active ?? historicalVersion(ctx, entry);
  if (perk === undefined || (active === undefined && perk.kind === "threshold"))
    return null;
  const role = classify(perk, entry, decision);
  if (role === null) return null;
  if (reservedForAnother(ctx, perk, entry)) return null;
  if (role !== "purchase") ctx.claimed.add(entry.id);
  const evidence: Evidence = {
    id: entry.id,
    label: entry.merchant,
    date: entry.date,
    amount: entry.amount,
    role,
    reason:
      decision === undefined
        ? reasonFor(role, entry, perk, ctx.settings.airline)
        : "Confirmed by you",
  };
  if (decision !== undefined) recordDecision(evidence, decision);
  if (active === undefined) {
    evidence.reason += ". Historical terms unknown";
    evidence.status = "Needs verification";
  }
  return {
    perk,
    evidence,
    confirmed: decision !== undefined,
    historic: active === undefined,
  };
}

// A same-day reversal must see the credit it unwinds, regardless of import order.
const roleOrder: Record<Evidence["role"], number> = {
  purchase: 0,
  use: 1,
  credit: 2,
  reward: 2,
  reversal: 3,
  fee: 4,
};

export function collect(ctx: ClaimContext) {
  const matches: Match[] = [];
  for (const e of ctx.entries) {
    const result = recognize(e, ctx);
    if (result !== null) matches.push(result);
  }
  for (const d of ctx.decisions) {
    if (
      d.action !== "use" ||
      d.date === undefined ||
      d.date > ctx.today ||
      (ctx.settings.since !== undefined && d.date < ctx.settings.since)
    )
      continue;
    const day = d.date;
    const perk = ctx.versions.find(
      (p) => p.id === d.perkId && effective(p, day),
    );
    if (perk === undefined) continue;
    const evidence: Evidence = {
      id: d.id,
      date: day,
      amount: d.amount ?? 0,
      label: perk.name,
      reason: "Recorded manually",
      role: "use",
      decisionId: d.id,
    };
    matches.push({ perk, evidence, confirmed: true, historic: false });
  }
  return matches.toSorted(
    (a, b) =>
      a.evidence.date.localeCompare(b.evidence.date) ||
      roleOrder[a.evidence.role] - roleOrder[b.evidence.role] ||
      a.evidence.id.localeCompare(b.evidence.id),
  );
}
