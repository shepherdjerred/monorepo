import type { EmailEnvelopeFields } from "@shepherdjerred/mailbox/transport/types.ts";

/** Banks, brokers, insurers, payroll, and payment services: all mail counts. */
const FINANCE_INSTITUTION_DOMAINS = [
  "usaa.com",
  "venmo.com",
  "chase.com",
  "amex.com",
  "aexp.com",
  "americanexpress.com",
  "citi.com",
  "sofi.com",
  "ally.com",
  "schwab.com",
  "fidelity.com",
  "robinhood.com",
  "workday.com",
  "myworkday.com",
  "audifinancialservices.com",
  "vwcredit.com",
  "edfinancial.com",
  "edfinancial.studentaid.gov",
  "upstart.com",
  "paypal.com",
  "stripe.com",
  "wellsfargo.com",
  "bankofamerica.com",
  "discover.com",
  "capitalone.com",
  "vanguard.com",
  "wealthfront.com",
] as const;

/** Shops send receipts and advertising from the same domain. */
const FINANCE_MERCHANT_DOMAINS = [
  "costco.com",
  "amazon.com",
  "apple.com",
  "itunes.com",
  "nordstrom.com",
  "crateandbarrel.com",
  "westelm.com",
  "bestbuy.com",
  "target.com",
] as const;

/** Every domain the archive search asks the mail server for. */
export const FINANCE_SENDER_DOMAINS: readonly string[] = [
  ...FINANCE_INSTITUTION_DOMAINS,
  ...FINANCE_MERCHANT_DOMAINS,
];

const MERCHANT_TRANSACTION_SUBJECT =
  /\b(?:order|ordered|receipt|shipped|shipment|delivered|refund|return|invoice|payment|purchase|charge|bill|statement|subscription|renews|renewal)\b/iu;

const FINANCE_SUBJECT_PATTERNS = [
  /\breceipt\b/iu,
  /\binvoice\b/iu,
  /\bstatement\b/iu,
  /\bpayslip\b/iu,
  /\bpay\s?stub\b/iu,
  /\bdirect deposit\b/iu,
  /\bcard purchase\b/iu,
  /\btransaction alert\b/iu,
  /\bpayment confirmation\b/iu,
  /\border confirmation\b/iu,
  /\byour order\b/iu,
  /\brsu\b/iu,
  /\bvesting\b/iu,
  /\btax document\b/iu,
  /\b1099\b/iu,
  /\bw-2\b/iu,
  /\bauto-?pay\b/iu,
  /\bloan payment\b/iu,
  /\bwire transfer\b/iu,
  /\bsubscription renewal\b/iu,
  /\bshipment\b/iu,
  /\bhas shipped\b/iu,
  /^ordered:/iu,
  /\bauto and property insurance\b/iu,
  /\brestricted stock\b/iu,
  /\bequity award\b/iu,
  /\brelease confirmation\b/iu,
  /\baudi financial\b/iu,
  /\bedfinancial\b/iu,
] as const;

/**
 * Domain of the one address in a `From` header, or null when the header does
 * not hold exactly one. The display name never counts: it is free text.
 */
export function senderAddressDomain(fromHeader: string): string | null {
  // Quoted names and (comments) are free text too.
  const unquoted = fromHeader
    .replaceAll(/"(?:[^"\\]|\\.)*"/gu, "")
    .replaceAll(/\([^()]*\)/gu, "")
    .trim();
  const angled = /^[^<>]*<([^<>\s]+)>$/u.exec(unquoted)?.[1];
  const address = angled ?? (/^[^<>\s]+$/u.test(unquoted) ? unquoted : null);
  if (address === null) return null;
  const at = address.lastIndexOf("@");
  if (at === -1) return null;
  const domain = address.slice(at + 1).toLowerCase();
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(domain) ? domain : null;
}

function isWithin(domain: string, parents: readonly string[]): boolean {
  return parents.some(
    (parent) => domain === parent || domain.endsWith(`.${parent}`),
  );
}

type SenderMail = {
  readonly sender: string;
  readonly subject: string;
  readonly listUnsubscribe?: string | null | undefined;
};

/**
 * Mail from a known finance sender. A shop's bulk mail (it carries
 * `List-Unsubscribe` and its subject names no transaction) is advertising.
 */
export function isFinanceSenderMail(input: SenderMail): boolean {
  const domain = senderAddressDomain(input.sender);
  if (domain === null) return false;
  if (isWithin(domain, FINANCE_INSTITUTION_DOMAINS)) return true;
  return (
    isWithin(domain, FINANCE_MERCHANT_DOMAINS) &&
    ((input.listUnsubscribe ?? null) === null ||
      MERCHANT_TRANSACTION_SUBJECT.test(input.subject))
  );
}

export function isFinanceRelevantEmail(
  input: SenderMail & { readonly folderPath?: string | undefined },
): boolean {
  if (isFinanceSenderMail(input)) return true;

  const folderLower = (input.folderPath ?? "").toLowerCase();
  if (folderLower.includes("finance") || folderLower.includes("receipt")) {
    return true;
  }

  return FINANCE_SUBJECT_PATTERNS.some((pattern) =>
    pattern.test(input.subject),
  );
}

/** Full text to store with a message: finance mail only, otherwise null. */
export function financeRawBody(
  parsed: Pick<
    EmailEnvelopeFields,
    "fromAddress" | "subject" | "listUnsubscribe"
  > & { readonly bodyText: string },
  folderPath: string,
): string | null {
  return isFinanceRelevantEmail({
    sender: parsed.fromAddress,
    subject: parsed.subject,
    listUnsubscribe: parsed.listUnsubscribe,
    folderPath,
  })
    ? parsed.bodyText
    : null;
}
