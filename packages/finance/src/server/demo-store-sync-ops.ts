import type {
  ConnectorSyncResult,
  NormalizedAccount,
  NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { absCents } from "@shepherdjerred/finance/engine/money.ts";
import type { EnrichmentProposal } from "@shepherdjerred/finance/enrichment/types.ts";
import type { DemoTxState } from "./demo-store-ops.ts";
import {
  mapNormalizedAccountGroup,
  reconcileSplitCents,
} from "./enrichment-apply-helpers.ts";
import {
  centsToDollars,
  dollarsToCents,
  formatShortDate,
} from "./prisma-store-mappers.ts";
import type {
  Account,
  ConnectorRow,
  ConnectorTier,
  Transaction,
  TransactionSplit,
} from "./types.ts";

export type ConnectorIngestSummary = {
  readonly transactionsIngested: number;
  readonly balancesUpdated: number;
  readonly syncedAt: string;
};

function upsertDemoAccount(
  accounts: Account[],
  normalized: NormalizedAccount,
  connector: string,
): Account {
  const balance = centsToDollars(BigInt(normalized.balance.currentCents));
  const idx = accounts.findIndex(
    (a) => a.id === normalized.externalId || a.name === normalized.name,
  );
  if (idx !== -1) {
    const existing = accounts[idx];
    if (existing !== undefined) {
      const updated: Account = { ...existing, balance, lastSync: "just now" };
      accounts[idx] = updated;
      return updated;
    }
  }
  const created: Account = {
    id: normalized.externalId,
    group: mapNormalizedAccountGroup(normalized.type),
    name: normalized.name,
    balance,
    delta30d: 0,
    connector,
    tier: "Tier 1",
    cred: "Class 1",
    lastSync: "just now",
    rescued: false,
    tag: "",
    meta: normalized.institutionName,
  };
  accounts.push(created);
  return created;
}

function toDemoTransaction(
  tx: NormalizedTransaction,
  accountId: string,
  connector: string,
): Transaction {
  const parsedDate = new Date(`${tx.postedDate}T00:00:00.000Z`);
  return {
    id: tx.externalId,
    date: Number.isNaN(parsedDate.getTime())
      ? tx.postedDate
      : formatShortDate(parsedDate),
    fullDate: tx.postedDate,
    merchant: tx.merchantName,
    accountId,
    source: connector,
    sourceTruth: false,
    category: tx.category ?? "Uncategorized",
    amount: centsToDollars(BigInt(tx.amountCents)),
    status: "review",
    confidence: 0.9,
    kind: "standard",
    provenance: {
      badge: `${connector} · Bank Feed`,
      tone: "slate",
      desc: tx.statementDescription,
      ref: tx.dedupHash.slice(0, 12),
    },
    audit: [
      {
        ts: "Just now",
        text: `Synced via ${connector}`,
        latest: true,
      },
    ],
  };
}

function rowMatchesConnector(row: ConnectorRow, connector: string): boolean {
  const target = connector.toLowerCase();
  const identity = `${row.id} ${row.name} ${row.covers}`.toLowerCase();
  if (identity.includes(target)) return true;
  const compact = target.replaceAll("-", " ");
  return identity.includes(compact);
}

export function demoIngestConnectorSyncResult(params: {
  readonly accounts: Account[];
  readonly connectors: ConnectorTier[];
  readonly txState: DemoTxState;
  readonly connector: string;
  readonly result: ConnectorSyncResult;
}): {
  readonly summary: ConnectorIngestSummary;
  readonly connectors: ConnectorTier[];
} {
  const { accounts, connectors, txState, connector, result } = params;
  const accountIdByExternal = new Map<string, string>();
  const updatedBalanceAccounts = new Set<string>();

  for (const acc of result.accounts) {
    const saved = upsertDemoAccount(accounts, acc, connector);
    accountIdByExternal.set(acc.externalId, saved.id);
    updatedBalanceAccounts.add(saved.id);
  }

  for (const bal of result.balances) {
    const targetId =
      accountIdByExternal.get(bal.accountExternalId) ?? bal.accountExternalId;
    const idx = accounts.findIndex((a) => a.id === targetId);
    if (idx !== -1) {
      const existing = accounts[idx];
      if (existing !== undefined) {
        accounts[idx] = {
          ...existing,
          balance: centsToDollars(BigInt(bal.currentCents)),
          lastSync: "just now",
        };
        updatedBalanceAccounts.add(existing.id);
      }
    }
  }

  let transactionsIngested = 0;
  const newTxs: Transaction[] = [];
  for (const tx of result.transactions) {
    if (
      txState.seenDedupHashes.has(tx.dedupHash) ||
      txState.transactions.some((existing) => existing.id === tx.externalId)
    ) {
      continue;
    }
    txState.seenDedupHashes.add(tx.dedupHash);
    const accountId =
      accountIdByExternal.get(tx.accountExternalId) ?? tx.accountExternalId;
    newTxs.push(toDemoTransaction(tx, accountId, connector));
    transactionsIngested += 1;
  }

  if (newTxs.length > 0) {
    txState.transactions = [...newTxs, ...txState.transactions];
  }

  const nextConnectors = connectors.map((tier) => ({
    ...tier,
    rows: tier.rows.map((row) =>
      rowMatchesConnector(row, connector)
        ? { ...row, lastSync: "just now" }
        : row,
    ),
  }));

  return {
    summary: {
      transactionsIngested,
      balancesUpdated: updatedBalanceAccounts.size,
      syncedAt: result.syncedAt,
    },
    connectors: nextConnectors,
  };
}

function applyProposalToDemoTx(
  existing: Transaction,
  proposal: EnrichmentProposal,
): Transaction {
  const targetAbsCents = absCents(dollarsToCents(existing.amount));
  const splitProposals = proposal.splits ?? [];
  const reconciled = reconcileSplitCents(targetAbsCents, splitProposals);
  const mappedSplits: TransactionSplit[] | undefined =
    reconciled.length > 0
      ? splitProposals.map((s, idx) => ({
          id: `${existing.id}-split-${String(idx)}`,
          item: s.label,
          sku: "",
          category:
            s.category ?? proposal.proposedCategory ?? existing.category,
          amount: centsToDollars(reconciled[idx] ?? 0n),
        }))
      : undefined;

  const nextStatus =
    proposal.status === "auto_approved" ? "approved" : "review";
  const nextCategory =
    mappedSplits === undefined
      ? (proposal.proposedCategory ?? existing.category)
      : `Split (${String(mappedSplits.length)} items)`;
  const nextNote = proposal.note.length > 0 ? proposal.note : existing.note;

  return {
    ...existing,
    merchant: proposal.proposedMerchant ?? existing.merchant,
    category: nextCategory,
    source: proposal.vendor ?? existing.source,
    sourceTruth: existing.sourceTruth || proposal.sourceTruth,
    confidence: Math.max(existing.confidence, proposal.confidence),
    status: nextStatus,
    kind: mappedSplits === undefined ? existing.kind : "split",
    ...(nextNote === undefined ? {} : { note: nextNote }),
    ...(mappedSplits === undefined ? {} : { splits: mappedSplits }),
    audit: [
      ...existing.audit.map((a) => ({ ...a, latest: false })),
      {
        ts: "Just now",
        text: `Enriched (${nextStatus})${proposal.vendor === null ? "" : ` via ${proposal.vendor}`}`,
        latest: true,
      },
    ],
  };
}

export function demoApplyEnrichmentProposals(
  txState: DemoTxState,
  proposals: readonly EnrichmentProposal[],
): { readonly appliedCount: number } {
  const byId = new Map<string, EnrichmentProposal>(
    proposals.map((p) => [p.transactionId, p]),
  );
  let appliedCount = 0;
  txState.transactions = txState.transactions.map((tx) => {
    const proposal = byId.get(tx.id);
    if (proposal === undefined) return tx;
    appliedCount += 1;
    return applyProposalToDemoTx(tx, proposal);
  });
  return { appliedCount };
}
