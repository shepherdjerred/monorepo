import type { ConnectorTier, ImapProvider } from "./types.ts";

export function createInitialConnectors(): ConnectorTier[] {
  return [
    {
      tier: "Tier 1 · Open Banking, Brokerage APIs & Signed Push Webhooks",
      rows: [
        {
          id: "c-simplefin",
          name: "SimpleFIN Bridge",
          covers:
            "SoFi (×3), Chase (×3), Ally HYSA, Amex Plat, Citi (×2), Edfinancial · Rank 2 Bank Truth",
          count: 11,
          status: "Healthy",
          lastSync: "4m ago",
          cls: "c1",
          clsLabel: "Class 1 · Token",
          logs: [
            "05:26 PT · Polled 11 accounts via SimpleFIN (0 drift)",
            "05:26 PT · 4 settled transactions ingested cleanly",
          ],
        },
        {
          id: "c-snaptrade",
          name: "SnapTrade",
          covers:
            "Fidelity (Brok, Roth), Schwab (Brok, RSU Vested), Robinhood Brok · Rank 1 Holdings & Lots",
          count: 5,
          status: "Healthy",
          lastSync: "5m ago",
          cls: "c1",
          clsLabel: "Class 1 · OAuth",
          logs: [
            "05:25 PT · Reconciled 5 brokerage NAVs to penny",
            "05:25 PT · Verified Q4 PINS RSU cost basis ($30.00/sh)",
          ],
        },
        {
          id: "c-walletfeed",
          name: "WalletFeed HMAC",
          covers:
            "Apple Card (Rescued), Apple Savings · Rank 1 Real-Time Push Webhook",
          count: 2,
          status: "Live Push",
          lastSync: "2m ago",
          cls: "c0",
          clsLabel: "Class 0 · HMAC",
          logs: [
            "05:28 PT · HMAC-SHA256 signature valid",
            "05:28 PT · Caught Apple One $30 → $33 subscription hike",
          ],
        },
      ],
    },
    {
      tier: "Tier 2 · Authenticated Portal & GraphQL Adapters",
      rows: [
        {
          id: "c-rhgql",
          name: "RH Gold GraphQL",
          covers:
            "Robinhood Gold Card (Rescued) · Rank 1 Direct Transactions & 3% Rewards",
          count: 1,
          status: "Healthy",
          lastSync: "5m ago",
          cls: "c1",
          clsLabel: "Class 1 · Token",
          logs: [
            "05:25 PT · GraphQL session refreshed unattended",
            "05:25 PT · Synced 14 posted charges + 3% points ledger",
          ],
        },
        {
          id: "c-costcogql",
          name: "Costco GraphQL",
          covers:
            "Warehouse & Costco.com SKU Receipts · Rank 1 Portal Truth (Supersedes IMAP)",
          count: 0,
          status: "Active",
          lastSync: "14m ago",
          cls: "c1",
          clsLabel: "Class 1 · Token",
          logs: [
            "05:16 PT · Matched Receipt #1148-2904 ($184.20) → 4 SKUs",
            "05:16 PT · Applied WA 10.25% non-grocery tax allocation",
          ],
        },
        {
          id: "c-fidnb",
          name: "Fidelity NetBenefits",
          covers:
            "Pinterest 401(k), Fidelity HSA (Rescued), Fidelity 529 (Rescued) · Rank 1 Workplace",
          count: 3,
          status: "Healthy",
          lastSync: "11m ago",
          cls: "c2",
          clsLabel: "Class 2 · TOTP",
          logs: [
            "05:19 PT · Synced 401(k), HSA, and 529 balances ($204,200)",
            "05:19 PT · Cross-checked Dec 24 Workday payroll deferrals",
          ],
        },
      ],
    },
    {
      tier: "Tier 3 · Resilient LLM-Browser Retail Portals (Monarch Blind Spots)",
      rows: [
        {
          id: "c-retail",
          name: "Retail LLM-Browser",
          covers:
            "Nordstrom TD, Crate & Barrel, West Elm, Best Buy Citi (4 Rescued) + Target · Rank 2",
          count: 5,
          status: "Healthy",
          lastSync: "18m ago",
          cls: "c2",
          clsLabel: "Class 2 · Browser",
          logs: [
            "05:12 PT · Swept 5 retail card portals in isolated headless contexts",
            "05:12 PT · Schema-validated JSON balances (-$2,340 total); 0 MFA prompts",
          ],
        },
      ],
    },
    {
      tier: "Tier 4 · Deterministic Loan Models & Always-On Mail Enrichment",
      rows: [
        {
          id: "c-loan",
          name: "LoanProfile + Workday",
          covers:
            "Audi S4 Loan (Rescued), Upstart (wind-down Mar ’27) + Workday Payslips · Rank 1 Math",
          count: 2,
          status: "Verified",
          lastSync: "1h ago",
          cls: "c0",
          clsLabel: "Class 0 · Local",
          logs: [
            "04:30 PT · Audi S4 5.49% APR P&I matched statement ($22,180)",
            "04:30 PT · Upstart payoff verified for Mar 2027 (3 payments left)",
          ],
        },
      ],
    },
  ];
}

export const IMAP_PROVIDERS: readonly ImapProvider[] = [
  {
    id: "imap-fastmail",
    name: "Fastmail",
    folder: "MailboxFolder: Finance/Receipts",
    vault: "Mailbox-Automation",
    sources: "Amazon JSON, Costco fallback, C&B, West Elm",
    parsed30d: 1284,
    host: "imap.fastmail.com:993",
    rule: "Primary IDLE stream · JSON receipt extractor & WA tax pro-rater",
  },
  {
    id: "imap-gmail",
    name: "Gmail INBOX",
    folder: "MailboxFolder: INBOX",
    vault: "Mailbox-Automation",
    sources: "Nordstrom, Best Buy, Venmo P2P notes",
    parsed30d: 342,
    host: "imap.gmail.com:993",
    rule: "Parses Venmo P2P memos & retail store card order confirmations",
  },
  {
    id: "imap-live",
    name: "Live",
    folder: "MailboxFolder: Finance",
    vault: "Mailbox-Automation",
    sources: "Legacy retail receipts & recurring alerts",
    parsed30d: 64,
    host: "outlook.office365.com:993",
    rule: "Captures legacy billing statements & subscription price-change notices",
  },
  {
    id: "imap-outlook",
    name: "Outlook",
    folder: "MailboxFolder: Receipts",
    vault: "Mailbox-Automation",
    sources: "Apple Store PDFs, USAA & travel confirmations",
    parsed30d: 148,
    host: "outlook.office365.com:993",
    rule: "Joins Apple Store invoices to WalletFeed HMAC settlements",
  },
  {
    id: "imap-gt",
    name: "Georgia Tech M365",
    folder: "MailboxFolder: INBOX",
    vault: "Mailbox-Automation",
    sources: "Workday forwarder & institutional notices",
    parsed30d: 18,
    host: "outlook.office365.com:993",
    rule: "PII sanitizer strips SSN/DOB/Address prior to deterministic parse",
  },
];
