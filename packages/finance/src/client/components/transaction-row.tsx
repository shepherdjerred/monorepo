import { StatusPill } from "@shepherdjerred/finance/client/components/status-pill.tsx";
import { fmtExact } from "@shepherdjerred/finance/client/format.ts";
import type { Transaction } from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";

export function TransactionRow({
  tx,
  accountName,
  isSelected,
  showCategory = false,
  onSelect,
}: {
  readonly tx: Transaction;
  readonly accountName: string;
  readonly isSelected: boolean;
  readonly showCategory?: boolean;
  readonly onSelect: (id: string) => void;
}): ReactNode {
  return (
    <tr
      className={isSelected ? "is-selected" : undefined}
      onClick={() => {
        onSelect(tx.id);
      }}
    >
      <td className="mono subtle col-date">{tx.date}</td>
      <td style={{ fontWeight: 500 }}>{tx.merchant}</td>
      <td className="muted">{accountName}</td>
      {showCategory && <td className="muted">{tx.category}</td>}
      <td>
        <span className={`src-badge ${tx.sourceTruth ? "truth" : ""}`}>
          {tx.source}
        </span>
      </td>
      <td className="col-status">
        <StatusPill status={tx.status} />
      </td>
      <td
        className={`num col-amt ${tx.amount > 0 ? "pos" : ""}`}
        style={{ fontWeight: 600 }}
      >
        {fmtExact(tx.amount, tx.amount > 0)}
      </td>
    </tr>
  );
}
