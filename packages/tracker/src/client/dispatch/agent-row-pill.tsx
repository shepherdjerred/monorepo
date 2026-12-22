import type { AgentAssignment } from "@shepherdjerred/agent-identity/dispatch-contract";

type PillMeta = {
  readonly label: string;
  readonly tone: "is-info" | "is-ok" | "is-warn";
};

function pillForStatus(status: AgentAssignment["status"]): PillMeta | null {
  switch (status) {
    case "queued":
    case "dispatching": {
      return { label: "Queued", tone: "is-info" };
    }
    case "running": {
      return { label: "Running", tone: "is-ok" };
    }
    case "needs_human": {
      return { label: "Needs reply", tone: "is-warn" };
    }
    case "pr_ready": {
      return { label: "PR ready", tone: "is-ok" };
    }
    case "completed":
    case "failed":
    case "cancelled": {
      return null;
    }
  }
}

/** Compact live agent assignment pill displayed on active issue rows. */
export function AgentRowPill({
  assignment,
}: {
  readonly assignment: AgentAssignment | undefined;
}) {
  if (assignment === undefined) return null;
  const pill = pillForStatus(assignment.status);
  if (pill === null) return null;
  return (
    <span
      className={`dispatch-row-pill ${pill.tone}`}
      data-agent-status={assignment.status}
    >
      <span className="dispatch-dot" aria-hidden="true" />
      <span>{pill.label}</span>
    </span>
  );
}
