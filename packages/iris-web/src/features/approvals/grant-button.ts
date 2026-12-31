import type { ApprovalActionDecision } from "#src/features/approvals/use-resolve-approval.ts";

type GrantButtonDecision = Exclude<ApprovalActionDecision, "deny">;

export type GrantButton = {
  readonly decision: GrantButtonDecision;
  readonly label: string;
  readonly ariaLabel?: string | undefined;
  readonly busyLabel: string;
  readonly variant: "secondary" | "primary";
  readonly featured: boolean;
};
