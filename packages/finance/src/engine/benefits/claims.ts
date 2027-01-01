import { diffDays } from "@shepherdjerred/finance/engine/recurring.ts";
import {
  allowance,
  buildPeriods,
  type Bucket,
  type ClaimContext,
} from "./allowances.ts";
import { collect, type Match } from "./recognition.ts";
import type { BenefitPeriod, Evidence, PerkSummary } from "./types.ts";

type Charge = Match & { bucket: Bucket; paid: number };
type Posting = {
  credit: Evidence;
  bucket: Bucket | null;
  remaining: number;
  shares: { charge: Charge; amount: number }[];
};

function candidates(charges: Charge[], credit: Evidence) {
  if (credit.linkedId !== undefined)
    return charges.filter((c) => c.evidence.id === credit.linkedId);
  return charges
    .filter((c) => {
      if (
        c.evidence.decisionId !== undefined &&
        c.evidence.linkedId !== undefined &&
        c.evidence.linkedId !== credit.id
      )
        return false;
      const gap = diffDays(c.evidence.date, credit.date);
      const room = (c.bucket.period.cap ?? Infinity) - c.bucket.period.used;
      return (
        gap >= 0 &&
        gap <= (c.perk.waitDays ?? 56) &&
        room > 0 &&
        -c.evidence.amount > c.paid
      );
    })
    .toReversed();
}

/** Dates alone cannot disambiguate a posting that spans an allowance reset. */
function plausible(open: Charge[], credit: Evidence) {
  const exact = open.filter((c) => {
    const left = (c.bucket.period.cap ?? Infinity) - c.bucket.period.used;
    return Math.min(left, -c.evidence.amount - c.paid) === credit.amount;
  });
  const candidatesByAmount = exact.length > 0 ? exact : open;
  if (
    candidatesByAmount.some((c) => c.bucket !== candidatesByAmount[0]?.bucket)
  ) {
    credit.status = "Needs verification";
    credit.reason +=
      ". More than one period could explain this credit. Link the purchase.";
    for (const charge of candidatesByAmount) {
      charge.evidence.status = "Needs verification";
      charge.evidence.reason += ". A credit could belong to another period";
    }
    return null;
  }
  return candidatesByAmount[0];
}

/** A posting can settle multiple smaller purchases but belongs to one allowance. */
function postCredit(
  credit: Evidence,
  charges: Charge[],
  fallback: Bucket | null,
): Posting {
  const open = candidates(charges, credit);
  const first = plausible(open, credit);
  if (first === null)
    return { credit, bucket: null, remaining: credit.amount, shares: [] };
  const bucket = first?.bucket ?? fallback;
  if (bucket === null)
    return { credit, bucket, remaining: credit.amount, shares: [] };
  const posting: Posting = {
    credit,
    bucket,
    remaining: credit.amount,
    shares: [],
  };
  let left = credit.amount;
  if (first !== undefined) {
    credit.linkedId = first.evidence.id;
    for (const charge of [first, ...open.filter((c) => c !== first)]) {
      if (left === 0 || charge.bucket !== bucket) continue;
      const amount = Math.min(
        left,
        Math.max(0, -charge.evidence.amount - charge.paid),
      );
      charge.paid += amount;
      charge.evidence.linkedId ??= credit.id;
      posting.shares.push({ charge, amount });
      left -= amount;
    }
  }
  bucket.period.used += credit.amount;
  return posting;
}

function reverse(reversal: Evidence, postings: Posting[]) {
  const prior =
    postings.findLast((p) => p.remaining === -reversal.amount) ??
    postings.findLast((p) => p.remaining >= -reversal.amount);
  if (prior === undefined) {
    reversal.status = "Needs verification";
    reversal.reason += ". Original credit unavailable";
    return;
  }
  reversal.linkedId = prior.credit.id;
  prior.remaining += reversal.amount;
  if (prior.bucket !== null) prior.bucket.period.used += reversal.amount;
  let left = -reversal.amount;
  for (const share of prior.shares.toReversed()) {
    const amount = Math.min(share.amount, left);
    share.charge.paid -= amount;
    share.amount -= amount;
    left -= amount;
  }
}

function needsVerification(charge: Charge, ctx: ClaimContext) {
  const { evidence, perk, confirmed, bucket } = charge;
  const enrollment = ctx.settings.enrollments?.[perk.id];
  const missing =
    perk.enrollment === true &&
    (enrollment === undefined || enrollment > evidence.date);
  return (
    ctx.stale ||
    bucket.uncertain ||
    (!confirmed && (missing || perk.id === "airline"))
  );
}

function classifyClaim(
  charge: Charge,
  ctx: ClaimContext,
): BenefitPeriod["status"] {
  const { evidence: e, perk, confirmed, paid } = charge;
  const overdue = diffDays(e.date, ctx.today) > (perk.waitDays ?? 56);
  if (e.expected === 0 && paid > 0) return "Reimbursed";
  if (e.status === "Needs verification") return e.status;
  if (e.expected === 0) return "Used";
  if (needsVerification(charge, ctx)) {
    e.reason += ctx.stale
      ? ". Refresh the account"
      : ". Check enrollment and eligibility";
    return "Needs verification";
  }
  if (overdue) return confirmed ? "Investigate" : "Needs verification";
  if (paid > 0) return "Partial";
  return confirmed ? "Awaiting credit" : "Likely used";
}

function finishCharge(charge: Charge, ctx: ClaimContext) {
  const { evidence: e, bucket, paid } = charge;
  const { period } = bucket;
  const room = Math.max(
    0,
    (period.cap ?? Infinity) - period.used - period.pending,
  );
  e.expected = Math.min(room, Math.max(0, -e.amount - paid));
  period.pending += e.expected;
  e.status = classifyClaim(charge, ctx);
  if (e.status === "Used") e.reason += ". Allowance already covered";
  if (e.status === "Needs verification" || e.status === "Investigate")
    e.reason += ". Verify the missing credit";
  if (
    e.status === "Investigate" ||
    (period.status !== "Investigate" && period.status !== "Needs verification")
  )
    period.status = e.status;
}

function reconcileUsage({ period, perk }: Bucket) {
  if (perk.kind === "threshold") period.used = Math.max(0, period.used);
  else if (period.cap !== null) period.used = Math.min(period.used, period.cap);
  period.remaining =
    period.cap === null ? null : Math.max(0, period.cap - period.used);
}

function finalize(bucket: Bucket, ctx: ClaimContext) {
  const { period, perk } = bucket;
  reconcileUsage(bucket);
  if (period.status === "Needs verification" || period.status === "Investigate")
    return;
  if (perk.kind === "threshold" && perk.threshold !== undefined) {
    period.status =
      period.used >= perk.threshold
        ? "Used"
        : period.end < ctx.today
          ? "Expired"
          : "Available";
    return;
  }
  if (period.pending > 0) {
    if (period.used > 0) period.status = "Partial";
    return;
  }
  if (period.used > 0 || period.status === "Used") {
    period.status =
      perk.kind === "manual" ||
      perk.kind === "threshold" ||
      period.status === "Used"
        ? "Used"
        : "Reimbursed";
  } else if (period.end < ctx.today) period.status = "Expired";
}

/** Cash can post after the final term. Never manufacture an allowance for its date. */
function reconcileOutsideTerms(
  e: Evidence,
  charges: Charge[],
  postings: Posting[],
) {
  if (e.role === "reversal") {
    reverse(e, postings);
    if (e.linkedId === undefined) return;
  } else if (e.role === "credit" || e.role === "reward") {
    const posting = postCredit(e, charges, null);
    if (posting.bucket === null) return;
    postings.push(posting);
  } else return;
  e.reason =
    e.role === "reversal"
      ? "Reversal of a credit for an earlier allowance"
      : "Credit for a purchase within the earlier benefit terms";
  delete e.status;
}

function apply(matches: Match[], buckets: Bucket[], ctx: ClaimContext) {
  const charges: Charge[] = [];
  const postings: Posting[] = [];
  const locate = (match: Match) => {
    const { date } = match.evidence;
    let bucket = buckets.find(
      (b) =>
        b.perk === match.perk && b.period.start <= date && b.period.end >= date,
    );
    if (bucket === undefined) {
      bucket = allowance(match.perk, date, ctx.anniversary);
      buckets.push(bucket);
    }
    return bucket;
  };
  for (const match of matches) {
    if (match.historic || match.evidence.role !== "purchase") continue;
    const bucket = locate(match);
    if (match.perk.kind === "threshold")
      bucket.period.used -= match.evidence.amount;
    else charges.push({ ...match, bucket, paid: 0 });
  }
  for (const match of matches) {
    if (match.historic) {
      reconcileOutsideTerms(match.evidence, charges, postings);
      continue;
    }
    const bucket = locate(match);
    const { evidence: e } = match;
    switch (e.role) {
      case "purchase":
        break;
      case "use":
        bucket.period.used += e.amount;
        bucket.period.status = "Used";
        break;
      case "credit":
      case "reward":
        bucket.period.received += e.amount;
        postings.push(postCredit(e, charges, bucket));
        break;
      case "reversal":
        bucket.period.received += e.amount;
        reverse(e, postings);
        break;
      case "fee":
        throw new Error("Fees cannot be benefit claims");
    }
  }
  for (const charge of charges) finishCharge(charge, ctx);
  for (const bucket of buckets) finalize(bucket, ctx);
}

function isPosting(e: Evidence) {
  return e.role === "credit" || e.role === "reward" || e.role === "reversal";
}

export function summarizePerk(ctx: ClaimContext): PerkSummary | null {
  const matches = collect(ctx);
  if (ctx.versions.some((p) => p.cadence === "fourYears")) {
    const anchor = matches.find(
      (m) => m.evidence.role === "credit" || m.evidence.role === "use",
    );
    const purchase =
      anchor === undefined
        ? undefined
        : matches.findLast(
            (m) =>
              m.evidence.role === "purchase" &&
              m.evidence.date <= anchor.evidence.date &&
              diffDays(m.evidence.date, anchor.evidence.date) <=
                (m.perk.waitDays ?? 56),
          );
    ctx = {
      ...ctx,
      anniversary: purchase?.evidence.date ?? anchor?.evidence.date ?? null,
    };
  }
  const buckets = buildPeriods(ctx);
  apply(matches, buckets, ctx);
  const selected = buckets
    .filter((b) => b.period.end >= ctx.start && b.period.start <= ctx.end)
    .toSorted((a, b) => a.period.start.localeCompare(b.period.start));
  const inRange = (e: Evidence) => e.date >= ctx.start && e.date <= ctx.end;
  const evidence = matches.map((m) => m.evidence).filter((e) => inRange(e));
  const current = selected.at(-1);
  const perk = current?.perk ?? ctx.versions[0];
  if (perk === undefined || (current === undefined && evidence.length === 0))
    return null;
  const { purchase: _purchase, credit: _credit, ...details } = perk;
  const unknown: BenefitPeriod = {
    start: ctx.start,
    end: ctx.end,
    cap: null,
    received: 0,
    used: 0,
    pending: 0,
    remaining: null,
    status: "Needs verification",
  };
  return {
    ...details,
    ...(current?.period ?? unknown),
    periods: selected.map((b) => b.period),
    received: evidence
      .filter((e) => isPosting(e))
      .reduce((sum, e) => sum + e.amount, 0),
    evidence,
  };
}
