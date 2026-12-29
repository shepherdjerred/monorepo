const FINANCE_SENDER_DOMAINS = [
  "costco.com",
  "amazon.com",
  "usaa.com",
  "venmo.com",
  "apple.com",
  "itunes.com",
  "chase.com",
  "amex.com",
  "americanexpress.com",
  "citi.com",
  "sofi.com",
  "ally.com",
  "schwab.com",
  "fidelity.com",
  "robinhood.com",
  "workday.com",
  "myworkday.com",
  "audifinancial",
  "edfinancial",
  "upstart.com",
  "nordstrom.com",
  "crateandbarrel.com",
  "westelm.com",
  "bestbuy.com",
  "target.com",
  "paypal.com",
  "stripe.com",
  "wellsfargo.com",
  "bankofamerica.com",
  "discover.com",
  "capitalone.com",
  "vanguard.com",
  "wealthfront.com",
] as const;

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
] as const;

export function isFinanceRelevantEmail(input: {
  readonly sender: string;
  readonly subject: string;
  readonly folderPath?: string | undefined;
}): boolean {
  const senderLower = input.sender.toLowerCase();
  if (FINANCE_SENDER_DOMAINS.some((domain) => senderLower.includes(domain))) {
    return true;
  }

  const folderLower = (input.folderPath ?? "").toLowerCase();
  if (folderLower.includes("finance") || folderLower.includes("receipt")) {
    return true;
  }

  return FINANCE_SUBJECT_PATTERNS.some((pattern) =>
    pattern.test(input.subject),
  );
}
