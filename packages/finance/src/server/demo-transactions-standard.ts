import type { RuleItem, Transaction } from "./types.ts";

export const STANDARD_TRANSACTIONS: readonly Transaction[] = [
  {
    id: "TX-8828",
    date: "Dec 20",
    fullDate: "Dec 20, 2026",
    merchant: "Apple Store — AirPods Pro",
    accountId: "apple-card",
    source: "WalletFeed",
    sourceTruth: true,
    category: "Electronics",
    amount: -249,
    status: "auto",
    confidence: 0.99,
    kind: "standard",
    note: "3% Daily Cash ($7.47) auto-routed to Apple Savings via WalletFeed HMAC push.",
    provenance: {
      badge: "WalletFeed HMAC · Class 0 Push",
      tone: "forest",
      desc: "Signed Apple Wallet webhook + Outlook receipt PDF joined cleanly.",
      ref: "Receipt #W941028371 · Bellevue WA",
    },
    audit: [
      {
        ts: "Dec 20 · 15:11:44",
        text: "WalletFeed HMAC pushed Apple Card settlement -$249.00; auto-applied Electronics",
        latest: true,
      },
    ],
  },
  {
    id: "TX-8825",
    date: "Dec 19",
    fullDate: "Dec 19, 2026",
    merchant: "Nordstrom Downtown Seattle",
    accountId: "nordstrom",
    source: "LLM-Browser",
    sourceTruth: false,
    category: "Apparel",
    amount: -118.6,
    status: "auto",
    confidence: 0.96,
    kind: "standard",
    note: "Merino crew sweater synced from Nordstrom TD Retail portal (incl. WA sales tax).",
    provenance: {
      badge: "LLM-Browser Retail · Nordstrom TD",
      tone: "slate",
      desc: "TD Retail portal scrape joined with Gmail INBOX receipt confirmation.",
      ref: "Flagship #001 · Seattle WA",
    },
    audit: [
      {
        ts: "Dec 19 · 20:05:18",
        text: "LLM-Browser Retail captured Nordstrom TD charge -$118.60",
        latest: true,
      },
    ],
  },
  {
    id: "TX-8822",
    date: "Dec 18",
    fullDate: "Dec 18, 2026",
    merchant: "Trader Joe's — Capitol Hill",
    accountId: "rh-gold",
    source: "RH Gold GraphQL",
    sourceTruth: true,
    category: "Groceries",
    amount: -134.85,
    status: "auto",
    confidence: 0.99,
    kind: "standard",
    note: "WA groceries (0% sales tax) · 3% points ($4.05) accrued in Robinhood Gold rewards.",
    provenance: {
      badge: "RH Gold GraphQL · Direct Portal",
      tone: "forest",
      desc: "Direct Robinhood Gold GraphQL transaction stream (unsupported in Monarch).",
      ref: "MCC 5411 · Seattle WA",
    },
    audit: [
      {
        ts: "Dec 18 · 18:40:12",
        text: "RH Gold GraphQL synced -$134.85; auto-categorized Groceries",
        latest: true,
      },
    ],
  },
  {
    id: "TX-8819",
    date: "Dec 17",
    fullDate: "Dec 17, 2026",
    merchant: "Best Buy — CalDigit USB-C Hub",
    accountId: "best-buy",
    source: "LLM-Browser",
    sourceTruth: false,
    category: "Home Office",
    amount: -169.99,
    status: "auto",
    confidence: 0.97,
    kind: "standard",
    note: "CalDigit desk hub captured from Best Buy Citi Retail Services portal.",
    provenance: {
      badge: "LLM-Browser Retail · Best Buy Citi",
      tone: "slate",
      desc: "Citi Retail Services portal + Gmail order confirmation.",
      ref: "Order BBY01-80694122",
    },
    audit: [
      {
        ts: "Dec 17 · 12:14:51",
        text: "LLM-Browser Retail synced Best Buy Citi -$169.99; auto-applied Home Office",
        latest: true,
      },
    ],
  },
  {
    id: "TX-8816",
    date: "Dec 16",
    fullDate: "Dec 16, 2026",
    merchant: "West Elm — Brass Table Lamp",
    accountId: "west-elm",
    source: "LLM-Browser",
    sourceTruth: false,
    category: "Home Decor",
    amount: -189,
    status: "auto",
    confidence: 0.95,
    kind: "standard",
    note: "Williams-Sonoma / Capital One Retail portal sync (South Lake Union WA).",
    provenance: {
      badge: "LLM-Browser Retail · West Elm",
      tone: "slate",
      desc: "Direct Capital One Retail portal sync + Fastmail invoice.",
      ref: "Order WE-3902841",
    },
    audit: [
      {
        ts: "Dec 16 · 16:33:04",
        text: "LLM-Browser Retail synced West Elm card -$189.00",
        latest: true,
      },
    ],
  },
  {
    id: "TX-8811",
    date: "Nov 18",
    fullDate: "Nov 18, 2026",
    merchant: "Schwab RSU Vest (PINS · Q4)",
    accountId: "schwab-rsu",
    source: "SnapTrade + Vest",
    sourceTruth: true,
    category: "Equity Vest · Net",
    amount: 11_700,
    status: "auto",
    confidence: 1,
    kind: "rsu",
    provenance: {
      badge: "SnapTrade · RSU Vest Reconciliation",
      tone: "forest",
      desc: "22% Federal supplemental sell-to-cover (0% WA state income tax).",
      ref: "Grant #PINS-2024-R2 · 390 net shares released",
    },
    rsu: {
      grossShares: 500,
      withheldShares: 110,
      netShares: 390,
      vestPrice: 30,
      grossValue: 15_000,
      taxWithheld: -3300,
      netValue: 11_700,
    },
    audit: [
      {
        ts: "Nov 18 · 09:35:14",
        text: "Reconciled 110 sell-to-cover shares (22% Fed -$3,300 · 0% WA state) → +$11,700",
        latest: true,
      },
    ],
  },
  {
    id: "TX-8801",
    date: "Dec 01",
    fullDate: "Dec 01, 2026",
    merchant: "Seattle Apartment Lease · ACH",
    accountId: "chase-chk",
    source: "SimpleFIN",
    sourceTruth: false,
    category: "Housing & Rent",
    amount: -2680,
    status: "auto",
    confidence: 1,
    kind: "standard",
    note: "Direct ACH rent debit from Chase Total Checking (base rent + garage).",
    provenance: {
      badge: "SimpleFIN · Recurring Lease Rule",
      tone: "slate",
      desc: "Matched recurring monthly housing ACH ($2,680.00).",
      ref: "Direct ACH · Seattle WA",
    },
    audit: [
      {
        ts: "Dec 01 · 07:01:12",
        text: "SimpleFIN synced -$2,680.00 ACH; auto-applied Housing & Rent",
        latest: true,
      },
    ],
  },
];

export function createInitialRules(): RuleItem[] {
  return [
    {
      id: "r1",
      name: "Costco GraphQL Portal Truth",
      match: "Merchant contains COSTCO + Receipt Match",
      action: "Supersede IMAP · Split WA groceries (0% tax) vs 10.25% non-food",
      hits: 18,
      enabled: true,
    },
    {
      id: "r2",
      name: "Workday WA Payslip Parser",
      match: "ACH PINTEREST PAYROLL + Workday PDF",
      action: "Record 0% WA state tax, WA PFML/Cares & auto-link 401(k)/HSA",
      hits: 24,
      enabled: true,
    },
    {
      id: "r3",
      name: "Audi S4 LoanProfile P&I",
      match: "ACH AUDI FIN SVCS ($742.18)",
      action: "Split 5.49% APR Interest expense vs Principal equity transfer",
      hits: 12,
      enabled: true,
    },
    {
      id: "r4",
      name: "Amazon Order JSON Pro-Rate",
      match: "Chase Amazon Prime + Fastmail Order JSON",
      action: "Expand multi-item orders & allocate WA 10.25% sales tax per SKU",
      hits: 47,
      enabled: true,
    },
    {
      id: "r5",
      name: "Transfer Guard Autopay Pair",
      match: "Checking ACH Debit ↔ Credit Card Payment (±2d)",
      action: "Mark Transfer & exclude from Cash Flow / Budgets",
      hits: 64,
      enabled: true,
    },
    {
      id: "r6",
      name: "Subscription Price-Hike Detector",
      match: "Recurring merchant delta > +$1.00 MoM",
      action: "Flag Price Watch alert on Recurring tab",
      hits: 3,
      enabled: true,
    },
  ];
}

export const INITIAL_HINTS_TXT = `# hints.txt — Deterministic Personal Finance Policies (WA)
# Evaluated after portal truth adapters, before LLM fallback.

[tax.washington]
state_income_tax = 0%
groceries_sales_tax = 0%
king_county_sales_tax = 10.25%
payroll_statutory = WA_PFML, WA_CARES

[merchants]
costco_warehouse   -> prefer Costco GraphQL over IMAP; split WA sales tax
amazon_marketplace -> split order JSON by SKU; Electronics vs Kitchen vs Home
audi_financial     -> LoanProfile(apr=5.49%); Principal=transfer, Interest=expense
upstart_loan       -> wind-down schedule (3 payments left -> $0 Mar 2027)
seattle_lease_ach  -> Housing & Rent (Fixed Flex Bucket)
trader_joes        -> Groceries (0% WA sales tax, Robinhood Gold 3%)

[alerts]
subscription_hike_threshold = $1.00/mo`;
