import type { SourceHealth } from "./types.ts";

const LAST_SYNC = "2026-12-26T13:26:00.000Z";

export const DEMO_SOURCES: readonly SourceHealth[] = [
  {
    id: "c-simplefin",
    provider: "simplefin",
    name: "Example Bank",
    status: "connected",
    detail: null,
    lastSuccessAt: LAST_SYNC,
    accounts: ["Example Checking", "Example Savings"],
  },
  {
    id: "c-snaptrade",
    provider: "snaptrade",
    name: "Example Brokerage",
    status: "connected",
    detail: null,
    lastSuccessAt: LAST_SYNC,
    accounts: ["Example 401(k)"],
  },
  {
    id: "c-walletfeed",
    provider: "walletfeed",
    name: "WalletFeed",
    status: "connected",
    detail: null,
    lastSuccessAt: LAST_SYNC,
    accounts: ["Apple Card"],
  },
];
