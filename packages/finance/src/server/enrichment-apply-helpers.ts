import type { AccountType as PrismaAccountType } from "#generated/prisma/client.ts";
import type { NormalizedAccount } from "@shepherdjerred/finance/connectors/ports/types.ts";
import {
  absCents,
  sumCents,
  type Cents,
} from "@shepherdjerred/finance/engine/money.ts";
import type { EnrichmentSplitProposal } from "@shepherdjerred/finance/enrichment/types.ts";

/**
 * Reconciles split amounts to positive bigint cents summing exactly to `targetAbsCents`.
 * Returns an empty array if `splits` is empty or cannot be reconciled without negative values.
 */
export function reconcileSplitCents(
  targetAbsCents: Cents,
  splits: readonly EnrichmentSplitProposal[],
): readonly Cents[] {
  if (splits.length === 0) return [];
  const raw = splits.map((s) => absCents(s.amountCents));
  const total = sumCents(raw);
  if (total === targetAbsCents) return raw;

  const diff = targetAbsCents - total;
  const lastIdx = raw.length - 1;
  const lastVal = raw[lastIdx];
  if (lastVal === undefined || lastVal + diff < 0n) {
    return [];
  }
  const adjusted = [...raw];
  adjusted[lastIdx] = lastVal + diff;
  return adjusted;
}

const NORMALIZED_TO_PRISMA_ACCOUNT_TYPE: Readonly<
  Record<NormalizedAccount["type"], PrismaAccountType>
> = {
  checking: "checking",
  savings: "savings",
  credit_card: "credit_card",
  brokerage: "investment",
  retirement_401k: "retirement",
  hsa: "investment",
  education_529: "investment",
  crypto: "investment",
  cash: "cash",
  loan: "loan",
  other: "other",
};

export function mapNormalizedAccountType(
  type: NormalizedAccount["type"],
): PrismaAccountType {
  return NORMALIZED_TO_PRISMA_ACCOUNT_TYPE[type];
}

export function isAssetAccountType(type: NormalizedAccount["type"]): boolean {
  return type !== "credit_card" && type !== "loan";
}
