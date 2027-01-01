import { financialAccounts } from "./catalog-accounts.ts";
import { rewardsCards } from "./catalog-rewards.ts";
import { platinum, sapphire } from "./catalog-travel.ts";
import type { BenefitAccount, Entry, Product } from "./types.ts";

export const products: Product[] = [
  platinum,
  sapphire,
  ...rewardsCards,
  ...financialAccounts,
];

const byId = new Map(products.map((product) => [product.id, product]));

function productFor(id: string): Product {
  const product = byId.get(id);
  if (product === undefined)
    throw new Error("Unregistered benefit product " + id);
  return product;
}

function hasFee(id: string, entries: Entry[]): boolean {
  const { fee } = productFor(id);
  return (
    fee !== undefined &&
    entries.some(
      (e) => e.amount < 0 && (fee.test(e.merchant) || fee.test(e.statement)),
    )
  );
}

type Rule = readonly [string, RegExp, RegExp];

const cards: Rule[] = [
  ["amex-platinum", /\b(?:american express|amex)\b/iu, /\bplatinum\b/iu],
  ["sapphire-preferred", /\bchase\b/iu, /\bsapphire preferred\b/iu],
  [
    "prime-visa",
    /\b(?:chase|amazon|prime visa)\b/iu,
    /\b(?:amazon prime|prime visa)\b/iu,
  ],
  ["capital-one-platinum", /\bcapital one\b/iu, /\bplatinum\b/iu],
  ["double-cash", /\bciti(?:bank)?\b/iu, /\bdouble cash\b/iu],
  ["apple-card", /\bapple\b/iu, /\bapple card\b/iu],
  [
    "best-buy-visa",
    /\b(?:citi(?:bank)?|best buy)\b/iu,
    /\bbest buy\b.+\bvisa\b/iu,
  ],
  ["crate-barrel", /\bimprint\b/iu, /\bcrate (?:and|&) barrel\b/iu],
  ["west-elm", /\b(?:capital one|west elm)\b/iu, /\bwest elm\b.+\bvisa\b/iu],
  ["nordstrom-retail", /\bnordstrom\b/iu, /\bnordstrom retail\b/iu],
  ["robinhood-gold", /\brobinhood\b/iu, /\bgold\b/iu],
];
const deposits: Rule[] = [
  ["apple-savings", /\bapple\b/iu, /\bsavings\b/iu],
  ["ally-spending", /\bally\b/iu, /\b(?:checking|spending)\b/iu],
  ["ally-savings", /\bally\b/iu, /\bsavings\b/iu],
  ["capital-one-360", /\bcapital one\b/iu, /\b360 checking\b/iu],
  [
    "capital-one-performance",
    /\bcapital one\b/iu,
    /\b360 performance savings\b/iu,
  ],
  ["penfed-savings", /\b(?:penfed|pentagon federal)\b/iu, /\bsavings\b/iu],
  ["sofi-savings", /\bsofi\b/iu, /\b(?:savings|vault)\b/iu],
  ["venmo-balance", /\bvenmo\b/iu, /\bbalance\b/iu],
];
const investments: Rule[] = [
  ["sofi-roth", /\bsofi\b/iu, /\broth ira\b/iu],
  ["sofi-traditional", /\bsofi\b/iu, /\btraditional ira\b/iu],
  ["sofi-brokerage", /\bsofi\b/iu, /\bbrokerage\b/iu],
  ["robinhood-brokerage", /\brobinhood\b/iu, /\b(?:brokerage|individual)\b/iu],
  ["robinhood-crypto", /\brobinhood\b/iu, /\bcrypto\b/iu],
  ["vanguard-401k", /\bvanguard\b/iu, /\b401\s?\(?k\)?/iu],
  ["schwab-individual", /\bschwab\b/iu, /\bindividual\b/iu],
];
const loans: Rule[] = [
  [
    "penfed-auto",
    /\b(?:penfed|pentagon federal)\b/iu,
    /\b(?:auto|vehicle|car) loan\b/iu,
  ],
  ["edfinancial-direct", /\bedfinancial\b/iu, /\b(?:student|direct) loan\b/iu],
  ["upstart-personal", /\bupstart\b/iu, /\bpersonal loan\b/iu],
];

function match(
  rules: Rule[],
  label: string,
  name: string,
): Product | undefined {
  const matches = rules.filter(
    ([, issuer, product]) => issuer.test(label) && product.test(name),
  );
  const first = matches[0];
  return first !== undefined && matches.length === 1
    ? productFor(first[0])
    : undefined;
}

function matchCard(
  label: string,
  name: string,
  own: Entry[],
): Product | undefined {
  if (/\b(?:business|corporate|delta|secured|platinum select)\b/iu.test(name))
    return undefined;
  if (/\bvenmo\b/iu.test(label)) {
    if (/\bdaily rewards\b/iu.test(name)) return productFor("venmo-daily");
    return own.some((e) => e.date < "2026-09-24") ||
      /\bmonthly rewards\b/iu.test(name)
      ? productFor("venmo-credit")
      : undefined;
  }
  if (
    /\brobinhood\b/iu.test(label) &&
    !/\bplatinum\b/iu.test(name) &&
    hasFee("robinhood-gold", own)
  )
    return productFor("robinhood-gold");
  return match(cards, label, name);
}

/** Recent appearances alone cannot prove the approval date, tier or monthly plan. */
export function identify(
  account: BenefitAccount,
  entries: Entry[],
): Product | undefined {
  const { name, institution, type } = account;
  const label = institution + " " + name;
  const own = entries.filter((e) => e.accountId === account.id);
  switch (type) {
    case "credit_card":
      return matchCard(label, name, own);
    case "checking":
    case "cash":
    case "savings":
      if (/\bsofi\b/iu.test(label) && /\bchecking\b/iu.test(name)) {
        return productFor(
          hasFee("sofi-plus", own) ? "sofi-plus" : "sofi-checking",
        );
      }
      return match(deposits, label, name);
    case "retirement":
    case "investment":
      return match(investments, label, name);
    case "loan":
      return match(loans, label, name);
    default:
      return undefined;
  }
}
