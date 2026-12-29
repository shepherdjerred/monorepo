import type {
  Transaction,
  TransactionSplit,
  TransactionStatus,
  WalletFeedEvent,
} from "./types.ts";

export type DemoUndoEntry = {
  readonly ids: readonly string[];
  readonly prevStatus: TransactionStatus;
};

export type DemoTxState = {
  transactions: Transaction[];
  readonly undoStack: DemoUndoEntry[];
  readonly seenDedupHashes: Set<string>;
};

export function demoApproveTransaction(state: DemoTxState, id: string) {
  const existing = state.transactions.find((t) => t.id === id);
  if (existing === undefined) {
    throw new Error(`Transaction not found: ${id}`);
  }
  if (existing.status !== "review") {
    const nextPending =
      state.transactions.find((t) => t.status === "review")?.id ?? null;
    return { transaction: existing, nextPendingId: nextPending };
  }
  state.undoStack.push({ ids: [existing.id], prevStatus: existing.status });
  const updated: Transaction = {
    ...existing,
    status: "approved",
    audit: [
      ...existing.audit.map((a) => ({ ...a, latest: false })),
      { ts: "Just now", text: "Approved via Finance Workbench", latest: true },
    ],
  };
  state.transactions = state.transactions.map((t) =>
    t.id === id ? updated : t,
  );
  const nextPending =
    state.transactions.find((t) => t.status === "review")?.id ?? null;
  return { transaction: updated, nextPendingId: nextPending };
}

export function demoUndoLastAction(state: DemoTxState) {
  const last = state.undoStack.pop();
  if (last === undefined) {
    return { revertedIds: [], focusId: null };
  }
  const idSet = new Set(last.ids);
  state.transactions = state.transactions.map((t) => {
    if (!idSet.has(t.id)) return t;
    const trimmed = t.audit.slice(0, -1);
    return {
      ...t,
      status: last.prevStatus,
      audit: trimmed.map((a, idx) => ({
        ...a,
        latest: idx === trimmed.length - 1,
      })),
    };
  });
  return { revertedIds: last.ids, focusId: last.ids[0] ?? null };
}

export function demoFlagTransactionForReview(state: DemoTxState, id: string) {
  const existing = state.transactions.find((t) => t.id === id);
  if (existing === undefined) {
    throw new Error(`Transaction not found: ${id}`);
  }
  const updated: Transaction = {
    ...existing,
    status: "review",
    audit: [
      ...existing.audit.map((a) => ({ ...a, latest: false })),
      { ts: "Just now", text: "Moved back to Needs Review", latest: true },
    ],
  };
  state.transactions = state.transactions.map((t) =>
    t.id === id ? updated : t,
  );
  return { transaction: updated };
}

export function demoSaveTransactionSplits(
  state: DemoTxState,
  id: string,
  splits: readonly TransactionSplit[],
) {
  const existing = state.transactions.find((t) => t.id === id);
  if (existing === undefined) {
    throw new Error(`Transaction not found: ${id}`);
  }
  const target = Math.abs(existing.amount);
  const sum = splits.reduce((s, r) => s + r.amount, 0);
  if (Math.abs(target - sum) >= 0.01) {
    throw new Error(
      `Split sum ($${sum.toFixed(2)}) must equal transaction total ($${target.toFixed(2)})`,
    );
  }
  const updated: Transaction = {
    ...existing,
    category: `Split (${String(splits.length)} items)`,
    splits: splits.map((s) => ({ ...s })),
    audit: [
      ...existing.audit.map((a) => ({ ...a, latest: false })),
      {
        ts: "Just now",
        text: `Saved ${String(splits.length)} balanced line-item splits ($${target.toFixed(2)})`,
        latest: true,
      },
    ],
  };
  state.transactions = state.transactions.map((t) =>
    t.id === id ? updated : t,
  );
  return { transaction: updated };
}

export function demoApproveHighConfidence(
  state: DemoTxState,
  minConfidence = 0.95,
) {
  const targets = state.transactions.filter(
    (t) => t.status === "review" && t.confidence >= minConfidence,
  );
  if (targets.length === 0) return { approvedIds: [], count: 0 };
  const ids = targets.map((t) => t.id);
  const idSet = new Set(ids);
  state.undoStack.push({ ids, prevStatus: "review" });
  state.transactions = state.transactions.map((t) => {
    if (!idSet.has(t.id)) return t;
    return {
      ...t,
      status: "approved",
      audit: [
        ...t.audit.map((a) => ({ ...a, latest: false })),
        {
          ts: "Just now",
          text: "Bulk-approved (≥95% confidence)",
          latest: true,
        },
      ],
    };
  });
  return { approvedIds: ids, count: ids.length };
}

export function demoIngestWalletFeed(
  state: DemoTxState,
  event: WalletFeedEvent,
) {
  const txId = `WF-${event.id}`;
  const existing = state.transactions.find((t) => t.id === txId);
  if (existing !== undefined) {
    if (event.isUpdate === true) {
      state.transactions = state.transactions.map((t) => {
        if (t.id !== txId) return t;
        return {
          ...t,
          fullDate: event.occurredAt,
          merchant: event.merchant,
          amount: event.amount,
          category: event.category ?? t.category,
          audit: [
            ...t.audit.map((a) => ({ ...a, latest: false })),
            {
              ts: "Just now",
              text: `WalletFeed HMAC updated ${event.merchant} ($${Math.abs(event.amount).toFixed(2)})`,
              latest: true,
            },
          ],
        };
      });
    }
    return { accepted: true, transactionId: txId };
  }
  const tx: Transaction = {
    id: txId,
    date: "Dec 26",
    fullDate: event.occurredAt,
    merchant: event.merchant,
    accountId: event.accountId ?? "apple-card",
    source: "WalletFeed",
    sourceTruth: true,
    category: event.category ?? "Uncategorized",
    amount: event.amount,
    status: "review",
    confidence: 0.96,
    kind: "standard",
    note: "Ingested live via signed WalletFeed HMAC webhook.",
    provenance: {
      badge: "WalletFeed HMAC · Class 0 Push",
      tone: "forest",
      desc: "Verified HMAC-SHA256 Apple Wallet push webhook.",
      ref: `Webhook Event ${event.id}`,
    },
    audit: [
      {
        ts: "Just now",
        text: `WalletFeed HMAC ingested ${event.merchant} ($${Math.abs(event.amount).toFixed(2)})`,
        latest: true,
      },
    ],
  };
  state.transactions = [tx, ...state.transactions];
  return { accepted: true, transactionId: txId };
}
