export type AccountGroupId =
  | "cash"
  | "investments"
  | "credit"
  | "retail"
  | "loans";

export type Account = {
  readonly id: string;
  readonly group: AccountGroupId;
  readonly name: string;
  readonly balance: number;
  readonly delta30d: number;
  readonly connector: string;
  readonly tier: string;
  readonly cred: string;
  readonly lastSync: string;
  readonly rescued: boolean;
  readonly tag: string;
  readonly meta: string;
};

export type AccountGroupSummary = {
  readonly id: AccountGroupId;
  readonly label: string;
  readonly total: number;
  readonly accounts: readonly Account[];
};

export type CategoryMover = {
  readonly name: string;
  readonly actual: number;
  readonly avg: number;
};

export type HistoricalMonth = {
  readonly id: string;
  readonly short: string;
  readonly full: string;
  readonly inc: number;
  readonly rsu: number;
  readonly exp: number;
  readonly nw: number;
  readonly assets: number;
  readonly debt: number;
  readonly pin: string | null;
  readonly movers: readonly CategoryMover[];
};

export type TransactionStatus = "review" | "approved" | "auto";
export type TransactionKind = "split" | "payslip" | "loan" | "rsu" | "standard";
export type ProvenanceTone = "forest" | "slate" | "ochre" | "terracotta";

export type TransactionSplit = {
  readonly id: string;
  readonly item: string;
  readonly sku: string;
  readonly category: string;
  readonly amount: number;
};

export type PayslipLine = {
  readonly label: string;
  readonly linked: string;
  readonly amount: number;
};

export type PayslipBreakdown = {
  readonly gross: number;
  readonly pretax: readonly PayslipLine[];
  readonly taxes: readonly PayslipLine[];
  readonly net: number;
  readonly employerMatch: number;
};

export type LoanSplitBreakdown = {
  readonly apr: number;
  readonly payment: number;
  readonly principal: number;
  readonly interest: number;
  readonly newBalance: number;
  readonly remainingMonths: number;
  readonly payoffDate: string;
};

export type RsuVestBreakdown = {
  readonly grossShares: number;
  readonly withheldShares: number;
  readonly netShares: number;
  readonly vestPrice: number;
  readonly grossValue: number;
  readonly taxWithheld: number;
  readonly netValue: number;
};

export type AuditEntry = {
  readonly ts: string;
  readonly text: string;
  readonly latest: boolean;
};

export type TransactionProvenance = {
  readonly badge: string;
  readonly tone: ProvenanceTone;
  readonly desc: string;
  readonly ref: string;
};

export type Transaction = {
  readonly id: string;
  readonly date: string;
  readonly fullDate: string;
  readonly merchant: string;
  readonly accountId: string;
  readonly source: string;
  readonly sourceTruth: boolean;
  readonly category: string;
  readonly amount: number;
  readonly status: TransactionStatus;
  readonly confidence: number;
  readonly kind: TransactionKind;
  readonly note?: string;
  readonly provenance: TransactionProvenance;
  readonly splits?: readonly TransactionSplit[];
  readonly payslip?: PayslipBreakdown;
  readonly loan?: LoanSplitBreakdown;
  readonly rsu?: RsuVestBreakdown;
  readonly audit: readonly AuditEntry[];
};

export type RuleItem = {
  readonly id: string;
  readonly name: string;
  readonly match: string;
  readonly action: string;
  readonly hits: number;
  readonly enabled: boolean;
};

export type CashFlowPeriodId = "dec" | "q4" | "fy";

export type CashFlowNode = {
  readonly id: string;
  readonly label: string;
  readonly val: number;
  readonly color: string;
  readonly isSave?: boolean;
};

export type CashFlowMerchant = {
  readonly name: string;
  readonly txns: number;
  readonly spent: number;
};

export type CashFlowPeriodData = {
  readonly period: CashFlowPeriodId;
  readonly label: string;
  /** Pay, interest and other ordinary income; share sales are separate. */
  readonly incomeTotal: number;
  readonly rsuTotal: number;
  readonly expenseTotal: number;
  readonly debtPaid: number;
  readonly invested: number;
  readonly netSaved: number;
  readonly rate: string;
  readonly rateWithRsu: string;
  readonly sources: readonly CashFlowNode[];
  readonly targets: readonly CashFlowNode[];
  readonly cats: readonly CategoryMover[];
  readonly merchants: readonly CashFlowMerchant[];
};

export type BudgetBucket = "Fixed" | "Non-Monthly" | "Flexible";

export type BudgetCategory = {
  readonly id: string;
  readonly name: string;
  readonly bucket: BudgetBucket;
  readonly spent: number;
  /** Null until someone sets a target. */
  readonly budget: number | null;
  /** Six-month average, offered as a starting target. */
  readonly suggested: number;
  readonly rollover: number;
  readonly note: string;
};

export type RecurringUpcoming = {
  readonly id: string;
  readonly due: string;
  readonly merchant: string;
  readonly account: string;
  readonly cadence: string;
  readonly amount: number;
  readonly kind: string;
  readonly next14: boolean;
  readonly hike?: string;
  readonly note: string;
};

export type RecurringSubscription = {
  readonly id: string;
  readonly name: string;
  readonly account: string;
  readonly monthly: number;
  readonly prev: number;
  readonly hike: string | null;
  readonly cadence: string;
  readonly note: string;
};

export type ConnectorClass = "c0" | "c1" | "c2";

export type ConnectorRow = {
  readonly id: string;
  readonly name: string;
  readonly covers: string;
  readonly count: number;
  readonly status: string;
  readonly lastSync: string;
  readonly cls: ConnectorClass;
  readonly clsLabel: string;
  readonly logs: readonly string[];
};

export type ConnectorTier = {
  readonly tier: string;
  readonly rows: readonly ConnectorRow[];
};

export type ImapProvider = {
  readonly id: string;
  readonly name: string;
  readonly folder: string;
  readonly vault: string;
  readonly sources: string;
  readonly parsed30d: number;
  readonly host: string;
  readonly rule: string;
};

export type OverviewSnapshot = {
  readonly asOfDate: string;
  readonly netWorth: number;
  readonly netWorthDelta30d: number;
  readonly netWorthDeltaPct: string;
  readonly decCashFlowNet: number;
  readonly decSavingsRate: string;
  readonly totalBudgetSpent: number;
  readonly totalBudgetTarget: number;
  readonly dayOfMonth: number;
  readonly daysInMonth: number;
  readonly pendingReviewCount: number;
  readonly totalAccounts: number;
  readonly syncedAccounts: number;
  readonly rescuedAccounts: number;
  readonly months: readonly HistoricalMonth[];
  readonly canUndo: boolean;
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

export type TransactionListFilter = {
  readonly accountId?: string | undefined;
  readonly status?:
    | "all"
    | "review"
    | "auto"
    | "approved"
    | "splits"
    | "enriched"
    | undefined;
  readonly category?: string | undefined;
  readonly search?: string | undefined;
  readonly limit?: number | undefined;
};
