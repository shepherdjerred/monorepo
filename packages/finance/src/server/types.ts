export type TransactionStatus = "review" | "approved" | "auto";

export type TransactionSplit = {
  readonly id: string;
  readonly item: string;
  readonly sku: string;
  readonly category: string;
  /** Always positive; the transaction carries the sign. */
  readonly amount: number;
};

/** One line in a list of transactions. Money is signed dollars. */
export type TransactionRow = {
  readonly id: string;
  readonly date: string; // YYYY-MM-DD
  readonly merchant: string;
  readonly accountId: string;
  readonly account: string;
  /** Null when nobody has filed it yet. */
  readonly category: string | null;
  readonly amount: number;
  readonly status: TransactionStatus;
  readonly pending: boolean;
  readonly hidden: boolean;
  /** A person said it looks wrong and has not settled it. */
  readonly flagged: boolean;
  readonly note: string | null;
  readonly splits: readonly TransactionSplit[];
};

export type RuleItem = {
  readonly id: string;
  readonly name: string;
  readonly match: string;
  readonly action: string;
  readonly enabled: boolean;
};

export type SourceStatus =
  | "connected"
  | "stale"
  | "needs_login"
  | "failing"
  | "not_configured";

/** One institution a source reaches, or the source itself. */
export type SourceHealth = {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly status: SourceStatus;
  readonly detail: string | null;
  readonly lastSuccessAt: string | null;
  readonly accounts: readonly string[];
};

export type WalletFeedEvent = {
  readonly id: string;
  readonly merchant: string;
  readonly amount: number;
  readonly accountId?: string | undefined;
  readonly category?: string | undefined;
  readonly occurredAt: string;
  readonly isUpdate?: boolean | undefined;
};
