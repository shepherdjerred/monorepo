import type { ActivityRun } from "@shepherdjerred/ops-model/merge-activity.ts";
import type { VisualProps } from "./visual-model.ts";

const previewLimit = 12;

export function historyRows(
  {
    runs,
    selected,
    runKey,
    pr,
  }: Pick<VisualProps, "runs" | "selected" | "runKey" | "pr">,
  all: boolean,
) {
  const sorted = runs.toSorted(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
  );
  if (all || sorted.length <= previewLimit) return sorted;
  const anchor = sorted.findLastIndex((run) =>
    runKey === undefined
      ? run.members.some(
          (member) => member.batchId === selected && member.prs.includes(pr),
        )
      : run.key === runKey,
  );
  const lastStart = sorted.length - previewLimit;
  const start =
    anchor === -1
      ? lastStart
      : Math.min(lastStart, Math.max(0, anchor - Math.floor(previewLimit / 2)));
  return sorted.slice(start, start + previewLimit);
}

function bounds(run: ActivityRun, now: number) {
  const start = Date.parse(run.startedAt);
  const end =
    run.endedAt === null
      ? run.state === "running" || run.state === "waiting"
        ? now
        : start
      : Date.parse(run.endedAt);
  return { start, end: Math.max(start, end) };
}

export function timeAxis(runs: ActivityRun[], now: number) {
  const ranges = runs.map((run) => ({ run, ...bounds(run, now) }));
  const origin = Math.min(...ranges.map((range) => range.start));
  const limit = Math.max(...ranges.map((range) => range.end));
  // A sole observed event is a point, not a run of invented duration.
  const span = limit - origin;
  const pos = (at: number) => (span === 0 ? 0 : (100 * (at - origin)) / span);
  const ticks = Array.from(
    { length: span < 4 ? 1 : 5 },
    (_, i) => origin + Math.floor((i * span) / 4),
  );
  const rows = ranges.map(({ run, start, end }) => ({
    run,
    start,
    end,
    left: pos(start),
    width: pos(end) - pos(start),
  }));
  return { origin, span, ticks, rows };
}

export function selectableMembers(run: ActivityRun, rows: VisualProps["rows"]) {
  const active = new Map(rows.map((row) => [row.id, row]));
  return run.members.flatMap(({ batchId, prs }) => {
    const batch = active.get(batchId);
    return prs.map((pr) => ({
      pr,
      batchId,
      available: batch?.members.some((member) => member.pr === pr) === true,
    }));
  });
}
