export type DedupHashInput = {
  readonly accountId: string;
  readonly postedDate: string;
  readonly amountCents: number;
  readonly merchantOrStatement: string;
  readonly externalHint?: string | undefined;
};

const PROCESSOR_PREFIX_PATTERN =
  /^(?:sq\s*\*|tst\s*\*|sp\s+|paypal\s*\*|pos\s+debit\s+|ach\s+debit\s+|ach\s+credit\s+|debit\s+card\s+purchase\s+)/u;

export function normalizeMerchantForDedup(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  const withoutPrefix = lowered.replace(PROCESSOR_PREFIX_PATTERN, "");
  return withoutPrefix
    .replaceAll(/[^a-z0-9\s]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function normalizeDateForDedup(postedDate: string): string {
  const trimmed = postedDate.trim();
  const direct = /^(\d{4}-\d{2}-\d{2})/u.exec(trimmed);
  if (direct?.[1] !== undefined) {
    return direct[1];
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    throw new TypeError(`Invalid postedDate for dedup hash: ${postedDate}`);
  }
  return new Date(parsed).toISOString().slice(0, 10);
}

/**
 * Computes a provider-agnostic SHA-256 deduplication hash for a transaction.
 *
 * Because the hash depends only on canonical account identity, normalized posted
 * date (YYYY-MM-DD), integer amount in cents, normalized merchant/statement text,
 * and an optional provider-independent hint (such as a check number or auth code),
 * migrating an account across SimpleFIN, Teller, WalletFeed, or Tier-3 unofficial
 * APIs produces identical hashes and zero duplicate ledger rows.
 */
export function computeDedupHash(input: DedupHashInput): string {
  if (!Number.isInteger(input.amountCents)) {
    throw new TypeError(
      `amountCents must be an integer, received ${String(input.amountCents)}`,
    );
  }
  const normalizedAccountId = input.accountId.trim().toLowerCase();
  const normalizedDate = normalizeDateForDedup(input.postedDate);
  const normalizedMerchant = normalizeMerchantForDedup(
    input.merchantOrStatement,
  );
  const normalizedHint =
    input.externalHint === undefined
      ? ""
      : input.externalHint.trim().toLowerCase();

  const canonical = [
    "v1",
    normalizedAccountId,
    normalizedDate,
    String(input.amountCents),
    normalizedMerchant,
    normalizedHint,
  ].join("|");

  return new Bun.CryptoHasher("sha256").update(canonical).digest("hex");
}
