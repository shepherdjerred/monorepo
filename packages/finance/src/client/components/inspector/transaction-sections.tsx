import { fmtExact } from "@shepherdjerred/finance/client/format.ts";
import type {
  LoanSplitBreakdown,
  PayslipBreakdown,
  RsuVestBreakdown,
  Transaction,
  TransactionSplit,
} from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";

const DEFAULT_SPLIT_CATEGORIES: readonly string[] = [
  "Groceries",
  "Household Supplies",
  "Auto Maintenance",
  "Taxes & Fees",
  "Electronics",
  "Kitchen & Home",
  "Home Furnishings",
  "Home Office",
  "Home Decor",
  "Apparel",
  "Dining & Coffee",
  "Auto Loan · P+I",
  "Housing & Rent",
  "Salary · Net Pay",
  "Equity Vest · Net",
  "Subscriptions",
];

export function PayslipSection({
  payslip,
}: {
  readonly payslip: PayslipBreakdown;
}): ReactNode {
  return (
    <div>
      <div className="insp-sec-head">
        <span className="eyebrow">Gross-to-Net Breakdown (WA)</span>
        <span className="mono pos" style={{ fontSize: 10.5 }}>
          0% WA Income Tax
        </span>
      </div>
      <div className="kv-list">
        <div className="kv-row" style={{ fontWeight: 600 }}>
          <span>Gross Semi-Monthly Pay</span>
          <span className="mono">{fmtExact(payslip.gross)}</span>
        </div>
        {payslip.pretax.map((r) => (
          <div key={r.label} className="kv-row">
            <span>
              {r.label}
              <span className="kv-sub">{r.linked}</span>
            </span>
            <span className="mono muted">{fmtExact(r.amount)}</span>
          </div>
        ))}
        {payslip.taxes.map((r) => (
          <div key={r.label} className="kv-row">
            <span>
              {r.label}
              <span className="kv-sub">{r.linked}</span>
            </span>
            <span className={`mono ${r.amount === 0 ? "pos" : "neg"}`}>
              {r.amount === 0 ? "$0.00" : fmtExact(r.amount)}
            </span>
          </div>
        ))}
        <div className="kv-row is-total">
          <span>Net Direct Deposit</span>
          <span className="mono pos">{fmtExact(payslip.net, true)}</span>
        </div>
      </div>
      <div className="mono subtle" style={{ fontSize: 10.5, marginTop: 6 }}>
        Memo: Employer 401(k) Match +{fmtExact(payslip.employerMatch)} credited
        to Fidelity.
      </div>
    </div>
  );
}

export function LoanSection({
  loan,
}: {
  readonly loan: LoanSplitBreakdown;
}): ReactNode {
  const pPct = Math.round((loan.principal / loan.payment) * 100);
  return (
    <div>
      <div className="insp-sec-head">
        <span className="eyebrow">
          LoanProfile P&amp;I Split ({loan.apr}% APR)
        </span>
        <span className="mono muted" style={{ fontSize: 10.5 }}>
          {loan.remainingMonths} mos left
        </span>
      </div>
      <div style={{ display: "flex", height: 10, gap: 2, marginBottom: 8 }}>
        <div
          style={{
            width: `${String(pPct)}%`,
            background: "var(--forest)",
            borderRadius: 2,
          }}
        />
        <div
          style={{
            width: `${String(100 - pPct)}%`,
            background: "var(--terracotta)",
            borderRadius: 2,
          }}
        />
      </div>
      <div className="kv-list">
        <div className="kv-row">
          <span>
            Principal Reduction
            <span className="kv-sub">Net-worth neutral equity</span>
          </span>
          <span className="mono pos">{fmtExact(loan.principal)}</span>
        </div>
        <div className="kv-row">
          <span>
            Interest Expense
            <span className="kv-sub">True cost ({loan.apr}% APR)</span>
          </span>
          <span className="mono neg">{fmtExact(loan.interest)}</span>
        </div>
        <div className="kv-row is-total">
          <span>Remaining Balance</span>
          <span className="mono">{fmtExact(loan.newBalance)}</span>
        </div>
      </div>
    </div>
  );
}

export function RsuSection({
  rsu,
}: {
  readonly rsu: RsuVestBreakdown;
}): ReactNode {
  return (
    <div>
      <div className="insp-sec-head">
        <span className="eyebrow">RSU Vest Tax Lot Breakdown</span>
      </div>
      <div className="kv-list">
        <div className="kv-row">
          <span>
            Gross Release ({rsu.grossShares} sh @ ${rsu.vestPrice.toFixed(2)})
          </span>
          <span className="mono">{fmtExact(rsu.grossValue)}</span>
        </div>
        <div className="kv-row">
          <span>Sell-to-Cover ({rsu.withheldShares} sh · 22% Fed · 0% WA)</span>
          <span className="mono neg">{fmtExact(rsu.taxWithheld)}</span>
        </div>
        <div className="kv-row is-total">
          <span>Net Shares Delivered ({rsu.netShares} sh)</span>
          <span className="mono pos">{fmtExact(rsu.netValue, true)}</span>
        </div>
      </div>
    </div>
  );
}

export function SplitsEditorSection({
  draftSplits,
  target,
  isBalanced,
  dirtySplits,
  isSaving,
  onChangeSplit,
  onAutoBalance,
  onSave,
}: {
  readonly draftSplits: readonly TransactionSplit[];
  readonly target: number;
  readonly isBalanced: boolean;
  readonly dirtySplits: boolean;
  readonly isSaving: boolean;
  readonly onChangeSplit: (
    idx: number,
    patch: Partial<TransactionSplit>,
  ) => void;
  readonly onAutoBalance: () => void;
  readonly onSave: () => void;
}): ReactNode {
  const sum = draftSplits.reduce((s, r) => s + r.amount, 0);
  const diff = Math.round((target - sum) * 100) / 100;
  const categoryOptions = [
    ...new Set([
      ...DEFAULT_SPLIT_CATEGORIES,
      ...draftSplits.map((sp) => sp.category),
    ]),
  ];

  return (
    <div>
      <div className="insp-sec-head">
        <span className="eyebrow">
          Editable Line-Item Splits ({draftSplits.length})
        </span>
        {isBalanced ? (
          dirtySplits ? (
            <button
              type="button"
              className="btn btn-sm btn-forest"
              disabled={isSaving}
              onClick={onSave}
            >
              {isSaving ? "Saving…" : "Save Splits"}
            </button>
          ) : null
        ) : (
          <button type="button" className="btn btn-sm" onClick={onAutoBalance}>
            Auto-balance
          </button>
        )}
      </div>
      <div className="split-list">
        {draftSplits.map((sp, i) => (
          <div key={sp.id} className="split-card">
            <div className="split-item-name">
              <span>{sp.item}</span>
              <span className="split-sku">{sp.sku}</span>
            </div>
            <div className="split-inputs">
              <select
                className="split-cat-select"
                value={sp.category}
                aria-label={`Category for ${sp.item}`}
                onChange={(e) => {
                  onChangeSplit(i, { category: e.target.value });
                }}
              >
                {categoryOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                className="split-amt-input"
                value={sp.amount}
                aria-label={`Amount for ${sp.item}`}
                onChange={(e) => {
                  const num = Number(e.target.value);
                  onChangeSplit(i, { amount: Number.isFinite(num) ? num : 0 });
                }}
              />
            </div>
          </div>
        ))}
      </div>
      <div className={`balance-check ${isBalanced ? "" : "is-off"}`}>
        <span>
          {fmtExact(sum)} / {fmtExact(target)}
        </span>
        <span>
          {isBalanced ? "Balanced ✓" : `Off by ${fmtExact(diff, true)}`}
        </span>
      </div>
    </div>
  );
}

export function TransactionFooter({
  tx,
  canUndo,
  isBalanced,
  onUndo,
  onApprove,
  onFlagReview,
}: {
  readonly tx: Transaction;
  readonly canUndo: boolean;
  readonly isBalanced: boolean;
  readonly onUndo: () => void;
  readonly onApprove: () => void;
  readonly onFlagReview: () => void;
}): ReactNode {
  if (tx.status === "review") {
    return (
      <div className="insp-footer">
        <button
          type="button"
          className="btn btn-sm"
          disabled={!canUndo}
          onClick={onUndo}
        >
          Undo <kbd>u</kbd>
        </button>
        <button
          type="button"
          className="btn btn-forest"
          disabled={!isBalanced}
          onClick={onApprove}
        >
          Approve <kbd>a</kbd>
        </button>
      </div>
    );
  }
  if (tx.status === "approved") {
    return (
      <div className="insp-footer">
        <span className="mono pos" style={{ fontSize: 11 }}>
          ✓ Approved &amp; committed
        </span>
        <button type="button" className="btn btn-sm" onClick={onFlagReview}>
          Undo Review
        </button>
      </div>
    );
  }
  return (
    <div className="insp-footer">
      <span className="mono muted" style={{ fontSize: 11 }}>
        Auto-applied ({Math.round(tx.confidence * 100)}%)
      </span>
      <button type="button" className="btn btn-sm" onClick={onFlagReview}>
        Flag for Review
      </button>
    </div>
  );
}
