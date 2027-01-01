import type { Perk, Product } from "./types.ts";

const checked = "2026-12-31";

function benefit(id: string, name: string, terms: string): Perk {
  return { id, name, terms, cadence: "year", cap: null, kind: "manual" };
}

// A null price leaves plan-specific fees unknown. Zero means a verified free base product.
function account(
  id: string,
  name: string,
  url: string,
  perks: Perk[],
): Product {
  return { id, name, url, perks, price: null, billing: "month", checked };
}

function freeAccount(
  id: string,
  name: string,
  url: string,
  perks: Perk[],
): Product {
  return { ...account(id, name, url, perks), price: 0 };
}

const checking = benefit(
  "overdraft",
  "Overdraft coverage",
  "Optional debit overdraft coverage can reach $50 with at least $1,000 of eligible recurring direct deposits per rolling 31 days. Check account eligibility.",
);
const savings = benefit(
  "vaults",
  "Savings Vaults",
  "Autopilot can route paycheck splits and roundups to Vaults. A Vault shares the parent account’s rate and membership.",
);
const investMatch: Perk = {
  id: "plus-match",
  name: "SoFi Plus deposit match",
  cadence: "year",
  kind: "match",
  from: "2026-08-18",
  cap: null,
  terms:
    "Plus membership at settlement can earn 1% on eligible ACH and instant SoFi Bank deposits into taxable investing accounts. Each deposit has a five-year retention period. Early withdrawals can forfeit the match.",
  credit:
    /\b(?:sofi )?plus (?:invest |deposit )?match\b|\bsofi invest match\b/iu,
};
const iraMatch: Perk[] = [
  {
    id: "ira-match",
    name: "IRA contribution match",
    cadence: "once",
    from: "2026-11-23",
    until: "2027-01-11",
    kind: "match",
    cap: null,
    terms:
      "2% on eligible cash contributions received via ACH or instant SoFi Bank transfer through January 11, 2027 at 11:59 p.m. ET. Check contribution room across IRAs. Allow five business days after settlement. Early withdrawals within five years can trigger recapture.",
    credit: /\b(?:ira (?:deposit |contribution )?match|sofi ira bonus)\b/iu,
  },
  {
    id: "rollover-match",
    name: "Capitalize rollover match",
    cadence: "year",
    kind: "match",
    cap: null,
    from: "2026-08-26",
    terms:
      "Eligible SoFi IRA rollovers initiated through Capitalize can earn 1%. Confirm the offer is still open and check the five-year holding requirement.",
    credit: /\b(?:ira |capitalize )?rollover match\b/iu,
  },
];
export const financialAccounts: Product[] = [
  freeAccount(
    "sofi-checking",
    "SoFi Checking",
    "https://www.sofi.com/banking/",
    [checking],
  ),
  {
    ...account(
      "sofi-plus",
      "SoFi Checking with Plus",
      "https://www.sofi.com/sofi-plus-subscription-fees-guide/",
      [
        { ...checking, url: "https://www.sofi.com/banking/" },
        benefit(
          "membership",
          "Plus membership",
          "Check your enhanced savings rate and investment match across eligible accounts. One subscription covers the membership.",
        ),
      ],
    ),
    price: 1000,
    shared: true,
    fee: /\bsofi plus(?: (?:membership|subscription|fee))?(?:\s*$|\s*\*)/iu,
  },
  freeAccount("sofi-savings", "SoFi Savings", "https://www.sofi.com/banking/", [
    {
      ...savings,
      url: "https://support.sofi.com/hc/en-us/articles/sofi-money-autopilot",
    },
    {
      ...benefit(
        "rate",
        "Savings rate",
        "Check rate eligibility through Plus, direct deposit or $5,000 in qualifying deposits in a rolling 31-day period.",
      ),
      url: "https://www.sofi.com/legal/banking-rate-sheet/",
    },
  ]),
  freeAccount(
    "ally-spending",
    "Ally Spending",
    "https://www.ally.com/bank/interest-checking-account",
    [
      {
        ...benefit(
          "atm",
          "ATM fee reimbursement",
          "Use Allpoint or MoneyPass for fee-free withdrawals. Other eligible US ATM fees are reimbursed up to $10 per statement cycle.",
        ),
        kind: "credit",
        credit: /\batm (?:fee |surcharge )(?:refund|rebate|reimbursement)\b/iu,
      },
    ],
  ),
  freeAccount(
    "ally-savings",
    "Ally Savings",
    "https://www.ally.com/bank/online-savings-account/",
    [
      benefit(
        "buckets",
        "Buckets and roundups",
        "Organize goals in savings buckets. Check your linked spending account to set up roundups.",
      ),
    ],
  ),
  freeAccount(
    "apple-savings",
    "Apple Savings",
    "https://support.apple.com/en-us/102676",
    [
      benefit(
        "daily-cash",
        "Daily Cash deposits",
        "Choose Savings as your Apple Card Daily Cash destination in Wallet. Deposits earn interest alongside other savings.",
      ),
    ],
  ),
  account(
    "capital-one-360",
    "Capital One 360 Checking",
    "https://www.capitalone.com/bank/early-paycheck/",
    [
      benefit(
        "paycheck",
        "Early paycheck",
        "Eligible payroll direct deposits may arrive up to two days early. The timing depends on the payer.",
      ),
    ],
  ),
  freeAccount(
    "capital-one-performance",
    "Capital One 360 Performance Savings",
    "https://www.capitalone.com/bank/savings-accounts/online-performance-savings-account/",
    [
      benefit(
        "automation",
        "Automatic savings",
        "Set savings rules and automatic transfers without a minimum balance requirement.",
      ),
    ],
  ),
  account(
    "penfed-savings",
    "PenFed Savings",
    "https://www.penfed.org/member-discounts",
    [
      benefit(
        "member",
        "Member discounts",
        "Check Credit Navigator for credit tools and review current member offers for tax preparation discounts.",
      ),
    ],
  ),
  account(
    "venmo-balance",
    "Venmo balance",
    "https://help.venmo.com/cs/articles/bank-transfer-timeline-vhel288",
    [
      benefit(
        "transfers",
        "Standard transfers",
        "Standard bank transfers carry no fee. Instant transfers have a separate fee.",
      ),
    ],
  ),
  account(
    "sofi-brokerage",
    "SoFi Invest brokerage",
    "https://www.sofi.com/sofiplus/invest/",
    [investMatch],
  ),
  account(
    "sofi-roth",
    "SoFi Roth IRA",
    "https://www.sofi.com/iramatchterms/",
    iraMatch,
  ),
  account(
    "sofi-traditional",
    "SoFi Traditional IRA",
    "https://www.sofi.com/iramatchterms/",
    iraMatch,
  ),
  account(
    "robinhood-brokerage",
    "Robinhood individual brokerage",
    "https://robinhood.com/us/en/gold/",
    [
      benefit(
        "gold",
        "Gold benefits",
        "Check Gold for variable yield on eligible cash and larger instant deposits. A Gold Card membership also provides Gold access.",
      ),
    ],
  ),
  account(
    "robinhood-crypto",
    "Robinhood Crypto",
    "https://robinhood.com/us/en/support/articles/staking/",
    [
      benefit(
        "staking",
        "Optional staking",
        "Check eligibility by location and asset. Review fees and unstaking delays before opting in.",
      ),
    ],
  ),
  account(
    "schwab-individual",
    "Schwab individual brokerage",
    "https://www.schwab.com/pricing",
    [
      benefit(
        "commission",
        "Online commissions",
        "Online trades in listed US stocks and ETFs have no commission. Check the pricing guide for other fees.",
      ),
    ],
  ),
  account(
    "vanguard-401k",
    "Vanguard 401(k)",
    "https://ownyourfuture.vanguard.com/content/iig-psx/us/en/learn/financial-planning/how-much-does-an-employer-match-help.html",
    [
      {
        ...benefit(
          "employer-match",
          "Employer match",
          "Verify eligibility, contribution formula and vesting in the plan documents. Only posted employer matches count toward your total.",
        ),
        kind: "match",
        credit: /\b(?:employer|company) match(?:ing)?(?: contribution)?\b/iu,
      },
    ],
  ),
  account(
    "edfinancial-direct",
    "Edfinancial Direct Loan",
    "https://edfinancial.studentaid.gov/auto-pay",
    [
      {
        ...benefit(
          "autopay",
          "Auto Pay rate reduction",
          "Eligible loans receive a 0.25 percentage point rate reduction during active repayment. School, grace, deferment and forbearance periods do not qualify.",
        ),
        enrollment: true,
      },
    ],
  ),
  account(
    "penfed-auto",
    "PenFed auto loan",
    "https://www.penfed.org/auto/car-buying-service.html",
    [
      benefit(
        "rate",
        "Car buying service discount",
        "Eligible purchases through the car buying service can qualify for discounted rates at origination. Confirm the actual rate in the signed loan agreement.",
      ),
    ],
  ),
  account(
    "upstart-personal",
    "Upstart personal loan",
    "https://www.upstart.com/personal-loans",
    [
      benefit("prepayment", "Early payoff", "No prepayment penalty applies."),
      {
        ...benefit(
          "schedule",
          "Payment schedule",
          "Eligible accounts can move their due date or split AutoPay into two monthly installments.",
        ),
        url: "https://upstarthelp.upstart.com/due-dates-payoff/108549-can-i-change-my-monthly-payment-date",
      },
    ],
  ),
];
