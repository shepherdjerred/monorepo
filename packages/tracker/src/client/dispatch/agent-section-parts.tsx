import { ExternalLink } from "lucide-react";
import type {
  AgentAssignment,
  DispatchProvider,
  DispatchProviderChoice,
  ProviderQuotaSnapshot,
  WorkerSummary,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import type { DispatchSelectOption } from "./dispatch-select.tsx";

const PROVIDER_META: readonly {
  readonly value: DispatchProvider;
  readonly label: string;
  readonly icon: string;
  readonly tone: string;
}[] = [
  { value: "claude-code", label: "Claude", icon: "CC", tone: "is-claude" },
  { value: "codex", label: "Codex", icon: "CX", tone: "is-codex" },
  { value: "antigravity", label: "Antigravity", icon: "AG", tone: "is-agy" },
  { value: "grok", label: "Grok", icon: "GK", tone: "is-grok" },
  { value: "muse", label: "Muse", icon: "MU", tone: "is-muse" },
];

const WORKER_ICONS: Readonly<Record<string, string>> = {
  karpathy: "KP",
  macbook: "MB",
  desktop: "WN",
  windows: "WN",
};

export const ASSIGNMENT_STATUS_LABELS = {
  queued: "Queued",
  dispatching: "Dispatching",
  running: "Running",
  needs_human: "Needs reply",
  pr_ready: "PR ready",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
} as const satisfies Record<AgentAssignment["status"], string>;

export function providerLabel(choice: DispatchProviderChoice | null): string {
  if (choice === null || choice === "auto") return "Auto";
  return PROVIDER_META.find((item) => item.value === choice)?.label ?? choice;
}

function workerIcon(worker: WorkerSummary): string {
  const known = WORKER_ICONS[worker.id.toLowerCase()];
  if (known !== undefined) return known;
  return worker.label.slice(0, 2).toUpperCase();
}

export function workerLabel(
  workerId: string | null,
  workers: readonly WorkerSummary[],
): string {
  if (workerId === null || workerId === "auto") return "Auto";
  return workers.find((item) => item.id === workerId)?.label ?? workerId;
}

export function buildProviderOptions(
  providers: readonly ProviderQuotaSnapshot[],
): DispatchSelectOption[] {
  const quotaByProvider = new Map(
    providers.map((item) => [item.provider, item]),
  );
  return [
    { value: "auto", label: "Auto", icon: "★", iconTone: "is-auto" },
    ...PROVIDER_META.map((item): DispatchSelectOption => {
      const quota = quotaByProvider.get(item.value);
      return {
        value: item.value,
        label: item.label,
        icon: item.icon,
        iconTone: item.tone,
        ...(quota === undefined
          ? {}
          : { meta: `${String(Math.round(quota.remainingPct))}%` }),
      };
    }),
  ];
}

export function buildWorkerOptions(
  workers: readonly WorkerSummary[],
): DispatchSelectOption[] {
  return [
    { value: "auto", label: "Auto", icon: "★", iconTone: "is-auto" },
    ...workers.map((worker): DispatchSelectOption => {
      const meta = worker.online
        ? worker.cpuUtilPct === null
          ? undefined
          : `${String(Math.round(worker.cpuUtilPct))}%`
        : "Offline";
      return {
        value: worker.id,
        label: worker.label,
        icon: workerIcon(worker),
        disabled: !worker.online,
        ...(meta === undefined ? {} : { meta }),
      };
    }),
  ];
}

export function AssignmentMeta({
  assignment,
  workers,
}: {
  readonly assignment: AgentAssignment;
  readonly workers: readonly WorkerSummary[];
}) {
  const provider = providerLabel(
    assignment.provider ?? assignment.requestedProvider,
  );
  const worker = workerLabel(
    assignment.workerMachine ?? assignment.requestedWorker,
    workers,
  );
  return (
    <dl className="dispatch-meta-list">
      <dt>Provider</dt>
      <dd>{provider}</dd>
      <dt>Worker</dt>
      <dd>{worker}</dd>
      {assignment.branch !== null && (
        <>
          <dt>Branch</dt>
          <dd className="dispatch-mono" title={assignment.branch}>
            {assignment.branch}
          </dd>
        </>
      )}
      {assignment.prNumber !== null && (
        <>
          <dt>PR</dt>
          <dd>
            {assignment.prUrl === null ? (
              <span className="dispatch-mono">
                #{String(assignment.prNumber)}
              </span>
            ) : (
              <a
                className="dispatch-pr-link"
                href={assignment.prUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                <span>#{String(assignment.prNumber)}</span>
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            )}
          </dd>
        </>
      )}
    </dl>
  );
}

export function HerdrEscapeRow({
  sessionRef,
  pending,
  onTakeOver,
}: {
  readonly sessionRef: string | null;
  readonly pending: boolean;
  readonly onTakeOver: () => void;
}) {
  return (
    <div className="dispatch-escape">
      {sessionRef !== null && (
        <span className="dispatch-mono dispatch-escape-ref" title={sessionRef}>
          {sessionRef}
        </span>
      )}
      <button
        type="button"
        className="dispatch-escape-link"
        disabled={pending}
        onClick={onTakeOver}
      >
        Take over in Herdr
      </button>
    </div>
  );
}
