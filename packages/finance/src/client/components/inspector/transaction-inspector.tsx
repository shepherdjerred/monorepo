import { StatusPill } from "@shepherdjerred/finance/client/components/status-pill.tsx";
import { fmtExact } from "@shepherdjerred/finance/client/format.ts";
import type {
  Account,
  Transaction,
  TransactionSplit,
} from "@shepherdjerred/finance/server/types.ts";
import { useState, type ReactNode } from "react";
import {
  LoanSection,
  PayslipSection,
  RsuSection,
  SplitsEditorSection,
  TransactionFooter,
} from "./transaction-sections.tsx";

function cloneSplits(
  splits: readonly TransactionSplit[] | undefined,
): TransactionSplit[] {
  return splits === undefined ? [] : splits.map((s) => ({ ...s }));
}

function autoBalanceSplits(
  splits: readonly TransactionSplit[],
  target: number,
): TransactionSplit[] {
  const others = splits.slice(0, -1).reduce((s, r) => s + r.amount, 0);
  const nextAmt = Math.max(0, Math.round((target - others) * 100) / 100);
  return splits.map((sp, i) =>
    i === splits.length - 1 ? { ...sp, amount: nextAmt } : sp,
  );
}

function TransactionKindDetails({
  tx,
}: {
  readonly tx: Transaction;
}): ReactNode {
  if (tx.kind === "payslip" && tx.payslip !== undefined) {
    return <PayslipSection payslip={tx.payslip} />;
  }
  if (tx.kind === "loan" && tx.loan !== undefined) {
    return <LoanSection loan={tx.loan} />;
  }
  if (tx.kind === "rsu" && tx.rsu !== undefined) {
    return <RsuSection rsu={tx.rsu} />;
  }
  if (tx.kind === "standard" && tx.note !== undefined) {
    return (
      <div
        style={{
          padding: "9px 10px",
          background: "var(--bg-canvas)",
          border: "1px solid var(--border)",
          borderRadius: 4,
          fontSize: 12,
          color: "var(--ink-secondary)",
        }}
      >
        {tx.note}
      </div>
    );
  }
  return null;
}

export function TransactionInspectorContent({
  tx,
  account,
  canUndo,
  onApprove,
  onUndo,
  onFlagReview,
  onSaveSplits,
  isSaving,
}: {
  readonly tx: Transaction;
  readonly account: Account | undefined;
  readonly canUndo: boolean;
  readonly onApprove: (id: string) => void;
  readonly onUndo: () => void;
  readonly onFlagReview: (id: string) => void;
  readonly onSaveSplits: (
    id: string,
    splits: readonly TransactionSplit[],
  ) => void;
  readonly isSaving: boolean;
}): ReactNode {
  const [draftSplits, setDraftSplits] = useState<TransactionSplit[] | null>(
    null,
  );

  const effectiveSplits = draftSplits ?? cloneSplits(tx.splits);
  const dirtySplits = draftSplits !== null;

  const target = Math.abs(tx.amount);
  const sum = effectiveSplits.reduce((s, r) => s + r.amount, 0);
  const isBalanced = tx.kind !== "split" || Math.abs(target - sum) < 0.005;

  const autoBalance = () => {
    if (effectiveSplits.length === 0) return;
    setDraftSplits(autoBalanceSplits(effectiveSplits, target));
  };

  return (
    <>
      <div className="insp-header">
        <div className="insp-top-row">
          <span className="eyebrow">Transaction Inspector</span>
          <StatusPill status={tx.status} />
        </div>
        <h2 className="insp-title">{tx.merchant}</h2>
        <div className="insp-sub-row">
          <span className="muted" style={{ fontSize: 11.5 }}>
            {tx.fullDate} · {account?.name ?? ""}
          </span>
          <span className={`insp-amount ${tx.amount > 0 ? "pos" : ""}`}>
            {fmtExact(tx.amount, tx.amount > 0)}
          </span>
        </div>
      </div>

      <div className="insp-body scroller">
        <div className={`prov-banner ${tx.provenance.tone}`}>
          <div className="prov-head">
            <span>{tx.provenance.badge}</span>
            <span>{Math.round(tx.confidence * 100)}%</span>
          </div>
          <div className="prov-desc">{tx.provenance.desc}</div>
          <div className="mono subtle" style={{ fontSize: 10, marginTop: 2 }}>
            {tx.provenance.ref}
          </div>
        </div>

        {tx.kind === "split" && effectiveSplits.length > 0 && (
          <SplitsEditorSection
            draftSplits={effectiveSplits}
            target={target}
            isBalanced={isBalanced}
            dirtySplits={dirtySplits}
            isSaving={isSaving}
            onChangeSplit={(idx, patch) => {
              setDraftSplits(
                effectiveSplits.map((row, i) =>
                  i === idx ? { ...row, ...patch } : row,
                ),
              );
            }}
            onAutoBalance={autoBalance}
            onSave={() => {
              onSaveSplits(tx.id, effectiveSplits);
              setDraftSplits(null);
            }}
          />
        )}

        <TransactionKindDetails tx={tx} />

        <div>
          <div className="insp-sec-head">
            <span className="eyebrow">AuditEvent Provenance Trail</span>
          </div>
          <ol className="audit-list">
            {tx.audit.map((a, idx) => (
              <li
                key={`${a.ts}-${String(idx)}`}
                className={`audit-item ${a.latest ? "latest" : ""}`}
              >
                <span className="audit-ts">{a.ts}</span>
                <span>{a.text}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <TransactionFooter
        tx={tx}
        canUndo={canUndo}
        isBalanced={isBalanced}
        onUndo={onUndo}
        onApprove={() => {
          if (dirtySplits && isBalanced) {
            onSaveSplits(tx.id, effectiveSplits);
            setDraftSplits(null);
          }
          onApprove(tx.id);
        }}
        onFlagReview={() => {
          onFlagReview(tx.id);
        }}
      />
    </>
  );
}
