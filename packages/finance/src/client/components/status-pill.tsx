import type { TransactionStatus } from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";

export function StatusPill({
  status,
}: {
  readonly status: TransactionStatus;
}): ReactNode {
  if (status === "review") {
    return (
      <span className="st-pill review">
        <span className="dot ochre" aria-hidden="true" />
        Needs Review
      </span>
    );
  }
  if (status === "approved") {
    return (
      <span className="st-pill approved">
        <span className="dot" aria-hidden="true" />
        Approved ✓
      </span>
    );
  }
  return (
    <span className="st-pill auto">
      <span className="dot" aria-hidden="true" />
      Auto-Applied
    </span>
  );
}
