import { useId, useState } from "react";
import { Button, Section } from "@shepherdjerred/console-ui";
import type { IssueDetailData } from "#client/data/api.ts";
import { addComment } from "#client/data/detail-mutations.ts";
import {
  DispatchProviderChoiceSchema,
  isActiveAssignmentStatus,
  type AgentAssignment,
  type DispatchProviderChoice,
  type ProviderQuotaSnapshot,
  type WorkerSummary,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import {
  invalidateIssueDispatch,
  useCancelIssueDispatch,
  useDispatchStatus,
  useEnqueueIssueDispatch,
  useIssueDispatch,
  useTakeOverIssueDispatch,
} from "./api.ts";
import {
  ASSIGNMENT_STATUS_LABELS,
  AssignmentMeta,
  HerdrEscapeRow,
  buildProviderOptions,
  buildWorkerOptions,
} from "./agent-section-parts.tsx";
import { DispatchSelect } from "./dispatch-select.tsx";

function ActiveRunCard({
  assignment,
  workers,
  cancelling,
  takingOver,
  onCancel,
  onTakeOver,
}: {
  readonly assignment: AgentAssignment;
  readonly workers: readonly WorkerSummary[];
  readonly cancelling: boolean;
  readonly takingOver: boolean;
  readonly onCancel: () => void;
  readonly onTakeOver: () => void;
}) {
  const tone = assignment.status === "running" ? "is-ok" : "is-info";
  return (
    <div className="dispatch-card" data-dispatch-status={assignment.status}>
      <span className={`dispatch-status-pill ${tone}`}>
        <span className="dispatch-dot" aria-hidden="true" />
        <span>{ASSIGNMENT_STATUS_LABELS[assignment.status]}</span>
      </span>
      <AssignmentMeta assignment={assignment} workers={workers} />
      <Button variant="danger" disabled={cancelling} onClick={onCancel}>
        Cancel
      </Button>
      <HerdrEscapeRow
        sessionRef={assignment.sessionRef}
        pending={takingOver}
        onTakeOver={onTakeOver}
      />
    </div>
  );
}

function NeedsReplyCard({
  identifier,
  assignment,
  workers,
  takingOver,
  onTakeOver,
}: {
  readonly identifier: string;
  readonly assignment: AgentAssignment;
  readonly workers: readonly WorkerSummary[];
  readonly takingOver: boolean;
  readonly onTakeOver: () => void;
}) {
  const replyId = useId();
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);

  async function submitReply() {
    const text = reply.trim();
    if (text === "" || sending) return;
    setSending(true);
    try {
      const outcome = await addComment(identifier, text, []);
      if (outcome.ok) {
        setReply("");
        invalidateIssueDispatch(identifier);
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="dispatch-card" data-dispatch-status="needs_human">
      <span className="dispatch-status-pill is-warn">
        <span className="dispatch-dot" aria-hidden="true" />
        <span>{ASSIGNMENT_STATUS_LABELS.needs_human}</span>
      </span>
      <AssignmentMeta assignment={assignment} workers={workers} />
      {assignment.questionSummary !== null &&
        assignment.questionSummary.trim() !== "" && (
          <p className="dispatch-question">{assignment.questionSummary}</p>
        )}
      <form
        className="dispatch-reply-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submitReply();
        }}
      >
        <label className="dispatch-field-label" htmlFor={replyId}>
          Reply in Tracker
        </label>
        <textarea
          id={replyId}
          className="dispatch-reply-input"
          rows={3}
          value={reply}
          placeholder="Answer the agent to resume…"
          onChange={(event) => {
            setReply(event.target.value);
          }}
        />
        <Button
          type="submit"
          variant="primary"
          disabled={sending || reply.trim() === ""}
        >
          Send reply
        </Button>
      </form>
      <HerdrEscapeRow
        sessionRef={assignment.sessionRef}
        pending={takingOver}
        onTakeOver={onTakeOver}
      />
    </div>
  );
}

function PrReadyCard({
  assignment,
  workers,
  sending,
  onSendAgain,
}: {
  readonly assignment: AgentAssignment;
  readonly workers: readonly WorkerSummary[];
  readonly sending: boolean;
  readonly onSendAgain: () => void;
}) {
  return (
    <div className="dispatch-card" data-dispatch-status="pr_ready">
      <span className="dispatch-status-pill is-ok">
        <span className="dispatch-dot" aria-hidden="true" />
        <span>{ASSIGNMENT_STATUS_LABELS.pr_ready}</span>
      </span>
      <AssignmentMeta assignment={assignment} workers={workers} />
      <Button disabled={sending} onClick={onSendAgain}>
        Send again
      </Button>
    </div>
  );
}

function IdleDispatchCard({
  lastAssignment,
  providers,
  workers,
  sending,
  onSend,
}: {
  readonly lastAssignment: AgentAssignment | null;
  readonly providers: readonly ProviderQuotaSnapshot[];
  readonly workers: readonly WorkerSummary[];
  readonly sending: boolean;
  readonly onSend: (
    provider: DispatchProviderChoice,
    worker: string | null,
  ) => void;
}) {
  const providerId = useId();
  const workerId = useId();
  const [provider, setProvider] = useState<DispatchProviderChoice>("auto");
  const [worker, setWorker] = useState("auto");

  return (
    <div className="dispatch-card" data-dispatch-status="idle">
      {lastAssignment?.status === "failed" &&
        lastAssignment.lastError !== null && (
          <p className="dispatch-note is-error">{lastAssignment.lastError}</p>
        )}
      <DispatchSelect
        id={providerId}
        name="dispatch-provider"
        label="Provider"
        value={provider}
        options={buildProviderOptions(providers)}
        disabled={sending}
        onChange={(next) => {
          const parsed = DispatchProviderChoiceSchema.safeParse(next);
          if (parsed.success) setProvider(parsed.data);
        }}
      />
      <DispatchSelect
        id={workerId}
        name="dispatch-worker"
        label="Worker"
        value={worker}
        options={buildWorkerOptions(workers)}
        disabled={sending}
        onChange={setWorker}
      />
      <Button
        variant="primary"
        disabled={sending}
        onClick={() => {
          onSend(provider, worker === "auto" ? null : worker);
        }}
      >
        Send to Agent
      </Button>
    </div>
  );
}

/**
 * Quiet, native Agent dispatch section mounted in the issue properties rail.
 * Independent of Issue Detail so an unreachable `agents` backend degrades cleanly.
 */
export function IssueAgentSection({
  issue,
}: {
  readonly issue: IssueDetailData;
}) {
  const statusQuery = useDispatchStatus();
  const issueQuery = useIssueDispatch(issue.identifier);
  const enqueue = useEnqueueIssueDispatch();
  const cancel = useCancelIssueDispatch();
  const takeOver = useTakeOverIssueDispatch();

  const assignment = issueQuery.data?.assignment ?? null;
  const active =
    assignment !== null && isActiveAssignmentStatus(assignment.status);
  // `assignment` is only ever the active run; a finished one is in history.
  const lastAssignment = assignment ?? issueQuery.data?.history[0] ?? null;
  const announcement =
    lastAssignment !== null && (active || lastAssignment.status === "failed")
      ? `Agent status: ${ASSIGNMENT_STATUS_LABELS[lastAssignment.status]}`
      : "";
  const workers = statusQuery.data?.workers ?? [];
  const providers = statusQuery.data?.providers ?? [];

  function renderBody() {
    if (statusQuery.error !== null || issueQuery.error !== null) {
      return (
        <p className="dispatch-note">
          Agent dispatch is currently unavailable.
        </p>
      );
    }
    if (statusQuery.isPending && issueQuery.isPending) {
      return <p className="dispatch-note">Checking agent status…</p>;
    }
    if (!active && statusQuery.data?.enabled === false) {
      return <p className="dispatch-note">Agent dispatch is not configured.</p>;
    }
    if (active && assignment.status === "needs_human") {
      return (
        <NeedsReplyCard
          identifier={issue.identifier}
          assignment={assignment}
          workers={workers}
          takingOver={takeOver.isPending}
          onTakeOver={() => {
            takeOver.mutate({
              identifier: issue.identifier,
              assignmentId: assignment.id,
            });
          }}
        />
      );
    }
    if (active && assignment.status === "pr_ready") {
      return (
        <PrReadyCard
          assignment={assignment}
          workers={workers}
          sending={enqueue.isPending}
          onSendAgain={() => {
            enqueue.mutate({
              identifier: issue.identifier,
              provider: "auto",
              worker: null,
              restartPrReady: true,
            });
          }}
        />
      );
    }
    if (active) {
      return (
        <ActiveRunCard
          assignment={assignment}
          workers={workers}
          cancelling={cancel.isPending}
          takingOver={takeOver.isPending}
          onCancel={() => {
            cancel.mutate({
              identifier: issue.identifier,
              assignmentId: assignment.id,
            });
          }}
          onTakeOver={() => {
            takeOver.mutate({
              identifier: issue.identifier,
              assignmentId: assignment.id,
            });
          }}
        />
      );
    }
    return (
      <IdleDispatchCard
        lastAssignment={lastAssignment}
        providers={providers}
        workers={workers}
        sending={enqueue.isPending}
        onSend={(provider, worker) => {
          enqueue.mutate({
            identifier: issue.identifier,
            provider,
            worker,
          });
        }}
      />
    );
  }

  return (
    <Section title="Agent">
      {/* Outlives the cards, which remount per status, so changes announce. */}
      <p className="ui-sr-only" role="status" aria-atomic="true">
        {announcement}
      </p>
      <div className="dispatch-rail-body">{renderBody()}</div>
    </Section>
  );
}
