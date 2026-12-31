import {
  Button,
  ButtonLink,
  Combobox,
  RelativeTime,
} from "@shepherdjerred/console-ui";
import type { ActivityRun } from "@shepherdjerred/ops-model/merge-activity.ts";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import {
  Bot,
  CheckCircle2,
  CircleX,
  Clock3,
  GitFork,
  Workflow,
} from "lucide-react";
import { Inspector } from "#src/client/inspector.tsx";
import { duration, statusText, timestamp } from "#src/client/queue-model.ts";
import type { VisualProps } from "./visual-model.ts";

type Detail = VisualProps & { batch: MergeStatus };
function history({ runs, selected, pr }: Detail) {
  return runs.filter((r) =>
    r.members.some((m) => m.batchId === selected && m.prs.includes(pr)),
  );
}

function describe(props: Detail) {
  const { batch, pr, trains } = props;
  const subject = "#" + String(pr);
  const group = trains.find((t) => t.id === batch.trainId);
  const runs = history(props);

  const state = group?.state;
  if (batch.state === "merged" || batch.state === "landed")
    return mainMessage(batch, subject);
  if (state === "unknown" || batch.state === "unknown")
    return [
      "Merges are paused until GitHub confirms the result.",
      group?.reason ?? batch.reason,
    ];
  if (batch.state === "needs-action") return needsAttention(batch, subject);
  return progressMessage(batch, subject, group, runs);
}
function needsAttention(batch: MergeStatus, subject: string) {
  return [
    batch.members.length > 1
      ? "This stack needs attention."
      : subject + " needs attention.",
    batch.reason ?? "Inspect the last run before retrying.",
  ];
}
function progressMessage(
  batch: MergeStatus,
  subject: string,
  group: VisualProps["trains"][number] | undefined,
  runs: ActivityRun[],
) {
  if (batch.state === "cancelled")
    return ["This submission was cancelled.", batch.reason];
  if (group?.state === "ready")
    return gateMessage(runs.at(-1), subject, group.reason);
  if (group?.state === "verifying" || group?.state === "assembling")
    return checkingMessage(runs, batch, subject, group);
  if (group?.state === "landing" || batch.state === "dispatching")
    return [
      "Hub is merging one group at a time.",
      "After GitHub confirms the changes, checks run again on main.",
    ];
  return [
    subject + " · " + statusText(batch),
    group?.reason ??
      batch.reason ??
      "Hub groups eligible submissions automatically and checks their changes together.",
  ];
}
function mainMessage(batch: MergeStatus, subject: string) {
  const proof = batch.mainPipeline;
  if (proof?.status === "success")
    return [
      subject + " is on main and published.",
      "The main run passed and registered with Delivery. Deployment is tracked separately.",
    ];
  if (batch.state === "landed" || proof?.status === "pending")
    return [
      subject + " is on main. Checks and publication are pending.",
      proof?.reason ?? "Hub is waiting for the main run for this revision.",
    ];
  return [
    subject +
      " is on main. " +
      (proof?.status === "superseded"
        ? "A later run replaced this one."
        : "Check the main run."),
    proof?.reason ?? "Publication is unconfirmed.",
  ];
}
function gateMessage(
  latest: ActivityRun | undefined,
  subject: string,
  reason: string | null,
) {
  const gate = latest?.blocker;
  const checks = latest?.workflows ?? [];
  if (gate === "publication")
    return [
      subject + " passed. Waiting for publishing to start.",
      "Main checks passed. The next merge can start once publishing begins.",
    ];
  if (gate === "verification")
    return [
      subject + " passed. Waiting for tests on main.",
      checks.length > 0
        ? "Required checks still running on main · " + checks.join(", ")
        : reason,
    ];
  return [subject + " passed. Waiting to merge.", reason];
}
function checkingMessage(
  runs: ActivityRun[],
  batch: MergeStatus,
  subject: string,
  group: VisualProps["trains"][number],
) {
  const split = runs.findLast(
    (r) =>
      r.trainId === group.parentTrainId &&
      r.kind === "checks" &&
      r.state === "failed",
  );
  const count = group.members
    .filter((m) => m.status === "included")
    .flatMap((m) => m.members).length;
  if (group.parentTrainId !== null)
    return [
      "A shared check failed. Hub split the group.",
      split?.isolated === batch.id
        ? "Hub is testing this submission separately. The cause is still unconfirmed."
        : "Hub is checking smaller groups to narrow down the cause. A shared failure alone cannot identify the problem.",
    ];
  if (runs.some((r) => r.previousBase && r.state === "passed"))
    return [
      subject + " passed on an earlier version of main.",
      "Main changed. Hub is checking the group again with the new changes.",
    ];
  return [
    group.state === "assembling"
      ? "Preparing changes for testing."
      : count > 1
        ? String(count) + " PRs are checking together."
        : subject + " is running checks.",
    group.reason,
  ];
}
export function Summary(props: Detail & { asOf: string }) {
  const [title, reason] = describe(props);
  return (
    <div className="mq-story">
      <GitFork size={18} aria-hidden />
      <div>
        <h2 aria-live="polite">{title}</h2>
        {reason !== null && reason !== undefined ? <p>{reason}</p> : null}
      </div>
      <span className="mq-story-updated">
        Updated <RelativeTime value={props.asOf} />
      </span>
    </div>
  );
}

function result(run: ActivityRun) {
  if (run.state === "passed") {
    if (run.kind === "checks")
      return run.previousBase ? "Passed · old main" : "Checks passed";
    return {
      wait: "Merge unblocked",
      merge: "Merged",
      main: "Main passed",
      publish: "Published",
    }[run.kind];
  }
  const phase = {
    wait: "Wait",
    merge: "Merge",
    main: "Main",
    publish: "Publication",
    checks: run.members.length > 1 ? "Group" : "Checks",
  }[run.kind];
  return phase + " · " + run.state;
}
function RunDetail({ run }: { run: ActivityRun }) {
  const members = run.members.flatMap((m) => m.prs.map((n) => "#" + String(n)));
  return (
    <div className="mq-run-detail">
      <strong>
        {run.trainId ?? "Submission"} · Attempt {run.attempt} · {result(run)}
      </strong>
      <p>
        {run.observed ? "Observed by Hub" : "Reported by CI"} ·{" "}
        {timestamp(run.startedAt)}{" "}
        {run.endedAt === null
          ? ""
          : " – " +
            timestamp(run.endedAt) +
            " · " +
            duration(
              Math.max(0, Date.parse(run.endedAt) - Date.parse(run.startedAt)),
            )}{" "}
        {run.baseSha === null ? "" : " · Revision " + run.baseSha.slice(0, 10)}
      </p>
      <p>{members.join(", ")}</p>
      {run.reason === null ? null : <p>{run.reason}</p>}
      {run.url === null ? null : (
        <ButtonLink href={run.url} target="_blank" rel="noreferrer">
          Open run
        </ButtonLink>
      )}
    </div>
  );
}
export function History(
  props: Detail & { scope: string; stale: boolean; view: "map" | "timeline" },
) {
  const { batch, choose, pr, rows, runKey, owners, pulls, view } = props;
  const owner = owners.get(batch.id)?.byPr?.get(pr);
  const runs = history(props);
  const run = runs.find((r) => r.key === runKey);
  const options = rows.flatMap((b) =>
    b.members.map((m) => ({
      value: b.id + "-" + String(m.pr),
      label: "#" + String(m.pr) + " · " + (pulls.get(m.pr)?.title ?? b.id),
      batch: b.id,
      pr: m.pr,
    })),
  );
  const link =
    owner?.agentKey === undefined
      ? null
      : "/agents/graph?" +
        new URLSearchParams({
          mode: "focus",
          agent: owner.agentKey,
          batch: batch.id,
          pr: String(pr),
          view,
        }).toString();
  return (
    <section className="mq-history" aria-label="Selected PR history">
      <div className="mq-history-head">
        <div className="mq-follow">
          <Combobox
            label="Follow a pull request"
            value={batch.id + "-" + String(pr)}
            options={options}
            onValueChange={(value: string | null) => {
              const selected = options.find((o) => o.value === value);
              if (selected) choose(selected.batch, selected.pr);
            }}
          />
        </div>
        <strong>
          {batch.id} ·{" "}
          {statusText(
            batch,
            props.trains.find((t) => t.id === batch.trainId),
          )}
        </strong>
        {link !== null && owner ? (
          <ButtonLink href={link}>
            <Bot size={14} aria-hidden />
            {owner.label}
            {owner.confidence === "inferred" ? " (inferred)" : ""}
          </ButtonLink>
        ) : null}
        <Button
          aria-expanded={runKey !== undefined}
          onClick={() => {
            choose(batch.id, pr, runKey === undefined ? "details" : undefined);
          }}
        >
          Details
        </Button>
      </div>
      <div className="mq-run-track">
        {runs.length > 0 ? (
          runs.map((r) => {
            const Icon =
              r.state === "passed"
                ? CheckCircle2
                : r.state === "failed"
                  ? CircleX
                  : r.state === "running"
                    ? Workflow
                    : Clock3;
            return (
              <button
                type="button"
                key={r.key}
                data-state={r.state}
                aria-expanded={r === run}
                onClick={() => {
                  choose(batch.id, pr, r === run ? undefined : r.key);
                }}
              >
                <span>
                  <Icon size={15} aria-hidden />
                  {result(r)}
                </span>
                <small>
                  {timestamp(r.startedAt)}
                  {r.trainId === null ? "" : " · " + r.trainId}
                </small>
              </button>
            );
          })
        ) : (
          <span>No run recorded yet.</span>
        )}
      </div>
      {run ? <RunDetail run={run} /> : null}
      {runKey === undefined ? null : (
        <Inspector
          batch={batch}
          train={props.trains.find((t) => t.id === batch.trainId)}
          owner={owner}
          pulls={pulls}
          scope={props.scope}
          stale={props.stale}
        />
      )}
    </section>
  );
}
