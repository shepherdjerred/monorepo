import type {
  PlanStatus,
  PlanStep,
  PlanStepStatus,
  ResearchWorkerState,
  SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  FileText,
  Loader2,
  Microscope,
  MinusCircle,
  XCircle,
} from "lucide-react";
import { useId, useState } from "react";
import {
  countDonePlanSteps,
  stepStatusLabel,
} from "#src/features/chat/interactive/interactive-helpers.ts";
import {
  summarizeResearchWorkers,
  type ResearchWorkersSummary,
} from "#src/features/workbench/research-progress-view.tsx";

function PlanStatusIndicator({ status }: { readonly status: PlanStatus }) {
  if (status === "active") {
    return (
      <>
        <span className="iris-thinking-dot" aria-hidden="true" />
        <span className="visually-hidden">Active plan</span>
      </>
    );
  }
  const Icon =
    status === "completed"
      ? CheckCircle2
      : status === "approved"
        ? Check
        : XCircle;
  const label =
    status === "completed"
      ? "Completed plan"
      : status === "approved"
        ? "Approved plan"
        : "Cancelled plan";
  const tone =
    status === "completed"
      ? "success"
      : status === "cancelled"
        ? "danger"
        : undefined;
  return (
    <>
      <Icon
        size={14}
        className={
          tone === undefined ? "iris-ic-fixed iris-ic-muted" : "iris-ic-fixed"
        }
        data-status={status}
        data-ic-tone={tone}
        aria-hidden="true"
      />
      <span className="visually-hidden">{label}</span>
    </>
  );
}

function ResearchStatusIcon({
  summary,
  size = 13,
}: {
  readonly summary: ResearchWorkersSummary;
  readonly size?: number;
}) {
  if (summary.running > 0) {
    return (
      <Loader2
        size={size}
        className="iris-spin iris-ic-fixed"
        data-ic-tone="accent"
        aria-hidden="true"
      />
    );
  }
  if (summary.errored > 0) {
    return (
      <AlertCircle
        size={size}
        className="iris-ic-fixed"
        data-ic-tone="danger"
        aria-hidden="true"
      />
    );
  }
  return (
    <Microscope
      size={size}
      className="iris-ic-fixed iris-ic-muted"
      aria-hidden="true"
    />
  );
}

function formatResearchChipLabel(summary: ResearchWorkersSummary): string {
  const sourcesLabel = `${String(summary.totalSources)} ${summary.totalSources === 1 ? "source" : "sources"}`;
  if (summary.running > 0) {
    return `${String(summary.running)}/${String(summary.total)} workers · ${sourcesLabel}`;
  }
  if (summary.errored > 0) {
    return `${String(summary.done)}/${String(summary.total)} workers · ${String(summary.errored)} failed`;
  }
  return `${String(summary.done)}/${String(summary.total)} workers · ${sourcesLabel}`;
}

export function ResearchTrayChip(props: {
  readonly workers: readonly ResearchWorkerState[];
  readonly isOpen?: boolean | undefined;
  readonly onToggle: () => void;
}) {
  const { workers, isOpen = false, onToggle } = props;
  if (workers.length === 0) return null;
  const summary = summarizeResearchWorkers(workers);
  const label = formatResearchChipLabel(summary);

  return (
    <button
      type="button"
      className="iris-run-research-chip iris-ic-tabular"
      aria-pressed={isOpen}
      data-running={summary.running > 0 ? "true" : "false"}
      data-errored={summary.errored > 0 ? "true" : "false"}
      onClick={onToggle}
    >
      <ResearchStatusIcon summary={summary} size={12} />
      <span>{label}</span>
      <span className="visually-hidden"> — research workbench</span>
    </button>
  );
}

function PlanStepIcon({ status }: { readonly status: PlanStepStatus }) {
  if (status === "in_progress") {
    return (
      <Loader2
        size={14}
        className="iris-plan-step-icon iris-ic-fixed iris-spin"
        data-ic-tone="accent"
        aria-hidden="true"
      />
    );
  }
  const Icon =
    status === "done"
      ? CheckCircle2
      : status === "skipped"
        ? MinusCircle
        : status === "failed"
          ? XCircle
          : Circle;
  const tone =
    status === "done" ? "success" : status === "failed" ? "danger" : undefined;
  return (
    <Icon
      size={14}
      className={
        tone === undefined
          ? "iris-plan-step-icon iris-ic-fixed iris-ic-muted"
          : "iris-plan-step-icon iris-ic-fixed"
      }
      data-ic-tone={tone}
      aria-hidden="true"
    />
  );
}

function PlanStepsReadOnly({ steps }: { readonly steps: readonly PlanStep[] }) {
  return (
    <ol className="iris-plan-steps iris-ic-col" role="list">
      {steps.map((step) => (
        <li
          key={step.id}
          className="iris-plan-step iris-ic-row"
          data-step-status={step.status}
        >
          <PlanStepIcon status={step.status} />
          <div className="iris-ic-grow">
            <span className="iris-plan-step-title">
              <span className="visually-hidden">
                {stepStatusLabel(step.status)}:{" "}
              </span>
              {step.title}
            </span>
            {step.note !== undefined && step.note !== "" ? (
              <p className="iris-plan-step-note iris-ic-muted">{step.note}</p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function ResearchOnlyTray(props: {
  readonly workers: readonly ResearchWorkerState[];
  readonly isWorkbenchOpen: boolean;
  readonly onToggleWorkbench?: (() => void) | undefined;
}) {
  const { workers, isWorkbenchOpen, onToggleWorkbench } = props;
  const summary = summarizeResearchWorkers(workers);
  const status =
    summary.running > 0
      ? "active"
      : summary.errored > 0
        ? "cancelled"
        : "completed";
  const heading =
    summary.running > 0
      ? "Research in progress"
      : summary.errored > 0
        ? "Research finished with errors"
        : "Research complete";
  const indeterminate = summary.running > 0 && summary.done === 0;

  return (
    <div className="iris-run-tray" data-status={status} data-expanded="false">
      <div className="iris-run-tray-bar iris-ic-row iris-ic-between">
        <div className="iris-ic-row iris-ic-grow">
          <ResearchStatusIcon summary={summary} size={14} />
          <span className="iris-run-tray-title">{heading}</span>
        </div>
        <div className="iris-ic-row iris-ic-fixed">
          {onToggleWorkbench === undefined ? null : (
            <ResearchTrayChip
              workers={workers}
              isOpen={isWorkbenchOpen}
              onToggle={onToggleWorkbench}
            />
          )}
        </div>
        {indeterminate ? (
          <progress
            className="iris-run-tray-progress"
            data-status={status}
            aria-label="Research in progress"
          />
        ) : (
          <progress
            className="iris-run-tray-progress"
            data-status={status}
            value={summary.done}
            max={Math.max(1, summary.total)}
            aria-label={`Research progress: ${String(summary.done)} of ${String(summary.total)} workers done`}
          />
        )}
      </div>
    </div>
  );
}

function PlanExpandedDrawer(props: {
  readonly id: string;
  readonly plan: SessionPlan;
  readonly onInspectPlanFile?: (() => void) | undefined;
}) {
  const { id, plan, onInspectPlanFile } = props;
  return (
    <div id={id} className="iris-plan-body iris-ic-col">
      {plan.summary !== undefined && plan.summary !== "" ? (
        <p className="iris-plan-summary">{plan.summary}</p>
      ) : null}
      <PlanStepsReadOnly steps={plan.steps} />
      {onInspectPlanFile === undefined ? null : (
        <div className="iris-ic-footer iris-ic-row iris-ic-actions">
          <button
            type="button"
            className="iris-quiet-btn iris-plan-file-link"
            onClick={onInspectPlanFile}
          >
            <FileText size={13} aria-hidden="true" />
            <span>View plan.md</span>
          </button>
        </div>
      )}
    </div>
  );
}

export type PlanStateStripProps = {
  readonly plan: SessionPlan | null;
  readonly researchWorkers?: readonly ResearchWorkerState[] | undefined;
  readonly isWorkbenchOpen?: boolean | undefined;
  readonly onToggleWorkbench?: (() => void) | undefined;
  readonly onInspectPlanFile?: (() => void) | undefined;
};

export function PlanStateStrip(props: PlanStateStripProps) {
  const {
    plan,
    researchWorkers = [],
    isWorkbenchOpen = false,
    onToggleWorkbench,
    onInspectPlanFile,
  } = props;
  const bodyId = useId();
  const visiblePlan = plan?.status === "awaiting_approval" ? null : plan;
  const statusKey =
    visiblePlan === null ? "" : `${visiblePlan.id}\0${visiblePlan.status}`;
  const [toggleState, setToggleState] = useState<{
    readonly statusKey: string;
    readonly expanded: boolean;
  }>({ statusKey, expanded: false });

  if (visiblePlan === null) {
    if (researchWorkers.length === 0) return null;
    return (
      <ResearchOnlyTray
        workers={researchWorkers}
        isWorkbenchOpen={isWorkbenchOpen}
        onToggleWorkbench={onToggleWorkbench}
      />
    );
  }

  const expanded =
    toggleState.statusKey === statusKey ? toggleState.expanded : false;
  const doneCount = countDonePlanSteps(visiblePlan.steps);
  const totalCount = visiblePlan.steps.length;
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <div
      className="iris-run-tray"
      data-status={visiblePlan.status}
      data-expanded={expanded ? "true" : "false"}
    >
      <div className="iris-run-tray-bar iris-ic-row iris-ic-between">
        <div className="iris-ic-row iris-ic-grow">
          <PlanStatusIndicator status={visiblePlan.status} />
          <span className="iris-run-tray-title">{visiblePlan.title}</span>
        </div>
        <div className="iris-ic-row iris-ic-fixed">
          {onToggleWorkbench !== undefined && researchWorkers.length > 0 ? (
            <ResearchTrayChip
              workers={researchWorkers}
              isOpen={isWorkbenchOpen}
              onToggle={onToggleWorkbench}
            />
          ) : null}
          <button
            type="button"
            className="iris-run-tray-toggle"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => {
              setToggleState({ statusKey, expanded: !expanded });
            }}
          >
            <span className="visually-hidden">{visiblePlan.title} — </span>
            <span className="iris-ic-tabular iris-run-tray-count">
              {String(doneCount)} / {String(totalCount)}
            </span>
            <span className="visually-hidden"> steps done</span>
            <Chevron
              size={14}
              className="iris-run-tray-chevron"
              aria-hidden="true"
            />
          </button>
        </div>
        <progress
          className="iris-run-tray-progress"
          data-status={visiblePlan.status}
          value={doneCount}
          max={Math.max(1, totalCount)}
          aria-label={`Plan progress: ${String(doneCount)} of ${String(totalCount)} steps done`}
        />
      </div>

      {expanded ? (
        <PlanExpandedDrawer
          id={bodyId}
          plan={visiblePlan}
          onInspectPlanFile={onInspectPlanFile}
        />
      ) : null}
    </div>
  );
}
