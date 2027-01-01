import type { Perk, Product } from "./types.ts";

const checked = "2026-12-31";
const redemption =
  /\b(?:cash\s?back (?:redemption|credit|reward)|rewards? (?:redemption|statement credit)|redeemed (?:points|rewards)|thankyou points redemption)\b/iu;

function cashback(terms: string): Perk {
  return {
    id: "rewards",
    name: "Rewards redeemed",
    kind: "reward",
    cap: null,
    cadence: "year",
    credit: redemption,
    terms,
  };
}

export const rewardsCards: Product[] = [
  {
    id: "prime-visa",
    name: "Chase Prime Visa",
    url: "https://creditcards.chase.com/cash-back-credit-cards/amazon-prime-rewards",
    checked,
    price: 0,
    billing: "year",
    perks: [
      cashback(
        "With eligible Prime, earn 5% at eligible Amazon, Prime Video, Whole Foods and Chase Travel purchases, otherwise 3%. Earn 2% on gas, dining and local transit, 1% elsewhere. Verify the linked membership.",
      ),
    ],
  },
  {
    id: "amazon-prime",
    name: "Amazon Prime",
    url: "https://www.aboutamazon.com/news/retail/amazon-free-delivery",
    checked,
    price: 13_900,
    billing: "year",
    shared: true,
    fee: /\b(?:amazon|amzn)\s*prime(?:\s+(?:membership|renewal|subscription)|\*|$)(?!\s*(?:video|channels|music|movies))/iu,
    perks: [
      {
        id: "delivery",
        name: "Prime delivery and streaming",
        kind: "manual",
        cap: null,
        cadence: "anniversary",
        terms:
          "Standard US Prime includes eligible free shipping, member deals and Prime Video. Confirm whether the account uses the $139 annual plan, $14.99 monthly plan or a discount.",
      },
    ],
  },
  {
    id: "double-cash",
    name: "Citi Double Cash",
    url: "https://www.citi.com/credit-cards/citi-double-cash-credit-card",
    checked,
    price: 0,
    billing: "year",
    perks: [
      cashback(
        "Earn 1% on purchases and another 1% as you pay. Eligible hotels, car rentals and attractions booked through Citi Travel earn 5% total.",
      ),
    ],
  },
  {
    id: "apple-card",
    name: "Apple Card",
    url: "https://www.apple.com/apple-card/",
    checked,
    price: 0,
    billing: "year",
    perks: [
      {
        ...cashback(
          "Earn 3% at Apple and select partners with Apple Pay, 2% on other Apple Pay purchases and 1% with the physical card. Check Wallet for the Daily Cash destination.",
        ),
        name: "Daily Cash",
        credit: /\bdaily cash (?:deposit|credit|redemption)\b/iu,
      },
    ],
  },
  {
    id: "capital-one-platinum",
    name: "Capital One Platinum",
    url: "https://www.capitalone.com/credit-cards/platinum/",
    checked,
    price: 0,
    billing: "year",
    perks: [
      {
        id: "foreign-fees",
        name: "No foreign transaction fees",
        terms:
          "Pay abroad without a card foreign transaction fee. Check Capital One for available merchant offers.",
        kind: "manual",
        cadence: "year",
        cap: null,
      },
    ],
  },
  {
    id: "robinhood-gold",
    name: "Robinhood Gold Card and membership",
    url: "https://invest.robinhood.com/creditcard/",
    checked,
    price: 5000,
    billing: "year",
    shared: true,
    fee: /\b(?:robinhood )?gold annual subscription\b|\brobinhood gold (?:membership|subscription|annual fee)\b/iu,
    perks: [
      {
        ...cashback(
          "The card requires Gold membership but adds no annual fee. Earn 3 points per eligible dollar and up to 5 on select portal travel. Statement credits can be worth less than brokerage cash back.",
        ),
        url: "https://robinhood.com/us/en/support/articles/robinhood-gold-card-rewards/",
      },
    ],
  },
  {
    id: "venmo-credit",
    name: "Venmo Credit Card",
    url: "https://help.venmo.com/cs/articles/venmo-credit-card-rewards-program-vhel325",
    checked,
    price: null,
    billing: "year",
    perks: [
      {
        ...cashback(
          "For approvals before September 24, 2026, each statement earns 3% in the top spending category, 2% in the next and 1% elsewhere. Verify approval date. Rewards post to the Venmo balance.",
        ),
        cadence: "month",
      },
    ],
  },
  {
    id: "venmo-daily",
    name: "Venmo Credit Card · daily rewards",
    url: "https://help.venmo.com/cs/articles/venmo-credit-card-rewards-program-vhel325",
    checked,
    price: null,
    billing: "year",
    perks: [
      {
        ...cashback(
          "For approvals after September 24, 2026, earn 3% on dining, entertainment and eligible Venmo checkout, plus 1% on qualifying dining or entertainment splits paid within 30 days. Other purchases earn 1%.",
        ),
        from: "2026-09-25",
      },
    ],
  },
  {
    id: "best-buy-visa",
    name: "My Best Buy Visa",
    url: "https://www.bestbuy.com/site/help-topics/best-buy-credit-cards/pcmcat204400050012.c?id=pcmcat204400050012",
    checked,
    price: null,
    billing: "year",
    perks: [
      {
        id: "certificates",
        name: "Reward certificates",
        kind: "manual",
        cadence: "year",
        cap: null,
        terms:
          "Choose 5% at Best Buy on standard credit or financing. Earn 3% on gas, 2% on groceries and dining, 1% on other outside purchases. Check the printed expiration date and consider Point Banking.",
      },
    ],
  },
  {
    id: "crate-barrel",
    name: "Crate & Barrel Visa Signature",
    url: "https://media-assets.imprint.co/partners/cb2/legal/rewards-terms-en",
    checked,
    price: null,
    billing: "year",
    perks: [
      {
        id: "certificates",
        name: "Reward Dollars",
        cadence: "year",
        kind: "manual",
        cap: null,
        terms:
          "Earn 10% at eligible brands, 4% on qualifying groceries and home furnishings, 1% elsewhere. Financing replaces rewards. Certificates issue in $20 increments and expire after 90 days. Use each in full.",
      },
      {
        id: "milestone",
        name: "Annual spending milestone",
        cadence: "anniversary",
        cap: 1_000_000,
        threshold: 1_000_000,
        kind: "threshold",
        from: checked,
        terms:
          "A $100 Reward Dollars bonus applies at $10,000 in net eligible card purchases each anniversary year. Verify returns and the actual certificate in Imprint.",
      },
    ],
  },
  {
    id: "nordstrom-retail",
    name: "Nordstrom retail card",
    url: "https://www.nordstrom.com/browse/nordy-club/terms-conditions",
    checked,
    price: null,
    billing: "year",
    perks: [
      {
        id: "nordy-club",
        name: "Nordstrom Notes and Rack discount",
        kind: "manual",
        cadence: "year",
        cap: null,
        terms:
          "Check Nordy Club for personal double points days and tier-based alterations reimbursements in Notes. Eligible Rack purchases receive 5% off. Points expire after 12 months without activity. Check each Note’s expiration.",
      },
      {
        id: "birthday",
        name: "Birthday offer",
        kind: "manual",
        cadence: "year",
        cap: null,
        url: "https://www.nordstrom.com/browse/nordy-club/faq",
        enrollment: true,
        terms:
          "Save your birthday at least 30 days before your birthday month and opt into marketing email. Use the one-time offer during that month.",
      },
    ],
  },
  {
    id: "west-elm",
    name: "West Elm Key Rewards Visa",
    url: "https://www.capitalone.com/credit-cards/westelm/",
    checked,
    price: 0,
    billing: "year",
    perks: [
      {
        id: "gold-rewards",
        name: "Gold rewards",
        kind: "manual",
        cadence: "year",
        cap: null,
        terms:
          "Choose 5% in rewards on eligible purchases at participating brands after the introductory period or select promotional financing.",
      },
      {
        id: "birthday",
        name: "Birthday certificate",
        kind: "manual",
        cadence: "year",
        cap: 2500,
        from: checked,
        terms:
          "Make a purchase in the 12 months before your birthday month. Keep the account current with valid email and US mailing address. Redeem the certificate within 30 days.",
      },
    ],
  },
];
