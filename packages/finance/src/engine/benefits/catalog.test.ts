import { expect, test } from "vitest";
import { identify, products } from "./catalog.ts";
import { platinum, sapphire } from "./catalog-travel.ts";
import type { BenefitAccount, Entry } from "./types.ts";

function example(
  type: string,
  institution: string,
  name: string,
): BenefitAccount {
  return { id: "sample", type, institution, name, stale: false, closed: false };
}

const posted: Entry = {
  id: "row",
  accountId: "sample",
  date: "2026-09-23",
  amount: -1234,
  statement: "Example",
  merchant: "Store",
  receipt: "",
};

const cases: [string, string, string, string][] = [
  ["credit_card", "American Express", "Platinum", "amex-platinum"],
  ["credit_card", "Chase", "Sapphire Preferred", "sapphire-preferred"],
  ["credit_card", "Chase", "Prime Visa", "prime-visa"],
  ["credit_card", "Citi", "Double Cash", "double-cash"],
  ["credit_card", "", "Apple Card", "apple-card"],
  ["credit_card", "Capital One", "Platinum", "capital-one-platinum"],
  ["credit_card", "Robinhood", "Gold Card", "robinhood-gold"],
  ["credit_card", "Venmo", "Monthly rewards", "venmo-credit"],
  ["credit_card", "Venmo", "Daily rewards", "venmo-daily"],
  ["credit_card", "Citibank", "My Best Buy Visa", "best-buy-visa"],
  ["credit_card", "Imprint", "Crate & Barrel Visa", "crate-barrel"],
  ["credit_card", "Nordstrom", "Nordstrom Retail", "nordstrom-retail"],
  ["credit_card", "Capital One", "West Elm Key Rewards Visa", "west-elm"],
  ["checking", "SoFi", "Checking", "sofi-checking"],
  ["savings", "SoFi", "Rainy day Vault", "sofi-savings"],
  ["checking", "Ally Bank", "Spending", "ally-spending"],
  ["savings", "Ally Bank", "Savings", "ally-savings"],
  ["savings", "", "Apple Savings", "apple-savings"],
  ["checking", "Capital One", "360 Checking", "capital-one-360"],
  [
    "savings",
    "Capital One",
    "360 Performance Savings",
    "capital-one-performance",
  ],
  ["savings", "PenFed", "Savings", "penfed-savings"],
  ["cash", "", "Venmo balance", "venmo-balance"],
  ["investment", "SoFi", "Brokerage", "sofi-brokerage"],
  ["retirement", "SoFi", "Roth IRA", "sofi-roth"],
  ["retirement", "SoFi", "Traditional IRA", "sofi-traditional"],
  ["investment", "Robinhood", "Brokerage", "robinhood-brokerage"],
  ["investment", "Robinhood", "Crypto", "robinhood-crypto"],
  ["investment", "Schwab", "Individual", "schwab-individual"],
  ["retirement", "Vanguard", "Example Co. 401(k)", "vanguard-401k"],
  ["loan", "Edfinancial", "Direct Loan", "edfinancial-direct"],
  ["loan", "PenFed", "Auto Loan", "penfed-auto"],
  ["loan", "Upstart", "Personal Loan", "upstart-personal"],
];

test.each(cases)("identifies %s at %s named %s", (type, issuer, name, id) => {
  expect(identify(example(type, issuer, name), [])?.id).toBe(id);
});

test("issuer, product and account type must agree", () => {
  for (const account of [
    example("credit_card", "Barclays", "Card"),
    example("credit_card", "American Express", "Delta Platinum"),
    example("credit_card", "American Express", "Business Platinum"),
    example("credit_card", "Capital One", "Platinum Secured"),
    example("credit_card", "Capital One", "West Elm"),
    example("savings", "Capital One", "Savings"),
    example("credit_card", "Robinhood", "Credit Card"),
    example("checking", "Chase", "Sapphire Preferred"),
    example("vehicle", "PenFed", "Auto Loan"),
  ])
    expect(identify(account, [])).toBeUndefined();
});

test("a first sighting after the Venmo transition cannot establish approval date", () => {
  const card = example("credit_card", "Venmo", "Visa");
  expect(identify(card, [posted])?.id).toBe("venmo-credit");
  expect(identify(card, [{ ...posted, date: "2026-09-24" }])).toBeUndefined();
});

test("shared subscriptions need an actual fee, not a reward or a charge on a different account", () => {
  const card = example("credit_card", "Robinhood", "Credit Card");
  const gold = { ...posted, statement: "Gold Annual Subscription" };
  expect(identify(card, [gold])?.id).toBe("robinhood-gold");
  expect(identify(card, [{ ...gold, accountId: "elsewhere" }])).toBeUndefined();
  const checking = example("checking", "SoFi", "Checking");
  expect(identify(checking, [{ ...posted, statement: "SOFI PLUS" }])?.id).toBe(
    "sofi-plus",
  );
  expect(
    identify(checking, [
      { ...posted, statement: "SOFI PLUS DEPOSIT MATCH", amount: 500 },
    ])?.price,
  ).toBe(0);
  const prime = products.find((p) => p.id === "amazon-prime");
  expect(prime?.fee?.test("AMAZON PRIME*EXAMPLE")).toBe(true);
  expect(prime?.fee?.test("AMAZON PRIME VIDEO")).toBe(false);
  expect(prime?.shared).toBe(true);
});

test("every catalog product has a unique ID and a matching test", () => {
  const ids = [...cases.map((item) => item[3]), "amazon-prime", "sofi-plus"];
  expect(products.map((p) => p.id).toSorted()).toEqual(ids.toSorted());
});

test.each(products)(
  "$name has ordered non-overlapping versions and stable matchers",
  (product) => {
    expect(product.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(product.url).toMatch(/^https:\/\//u);
    expect(product.perks.length).toBeGreaterThan(0);
    if (product.price !== null)
      expect(Number.isSafeInteger(product.price) && product.price >= 0).toBe(
        true,
      );
    const ends = new Map<string, string>();
    for (const perk of product.perks) {
      const from = perk.from ?? "0001-01-01";
      const until = perk.until ?? "9999-12-31";
      expect(from <= until && from > (ends.get(perk.id) ?? "")).toBe(true);
      ends.set(perk.id, until);
      expect(perk.terms.length).toBeGreaterThan(0);
      if (perk.cap !== null)
        expect(Number.isSafeInteger(perk.cap) && perk.cap > 0).toBe(true);
      if (perk.url !== undefined) expect(perk.url).toMatch(/^https:\/\//u);
      for (const regex of [product.fee, perk.purchase, perk.credit]) {
        expect(regex?.global).not.toBe(true);
        expect(regex?.sticky).not.toBe(true);
      }
    }
  },
);

const credit = (label: string) =>
  platinum.perks.find((p) => p.credit?.test(label))?.id;

test("issuer descriptions distinguish reimbursements from store refunds and unrelated purchases", () => {
  expect(credit("Platinum Digital Entertainment Credit")).toBe("digital");
  expect(credit("AMEX CLEAR PLUS CREDIT")).toBe("clear");
  expect(credit("AMEX Global Entry or TSA Precheck Credit")).toBe("travel-id");
  expect(credit("Platinum Hotel Credit")).toBe("hotel");
  expect(credit("Platinum Uber One Credit")).toBe("uber-one");
  expect(credit("Platinum Resy Credit")).toBe("resy");
  expect(credit("Platinum lululemon Credit")).toBe("lululemon");
  expect(credit("Lululemon refund")).toBeUndefined();
  expect(credit("Credit card payment")).toBeUndefined();
  expect(
    platinum.perks
      .find((p) => p.id === "lululemon")
      ?.purchase?.test("AplPay LULULEMON"),
  ).toBe(true);
  expect(platinum.fee?.test("RENEWAL MEMBERSHIP FEE")).toBe(true);
  expect(sapphire.fee?.test("Annual Membership Fee")).toBe(true);
  expect(sapphire.perks.some((p) => p.credit?.test("STATEMENT CREDIT"))).toBe(
    false,
  );
});
