import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  ArrowUpRight,
  GitBranch,
  GitMerge,
  Layers,
  Split,
  SquareTerminal,
} from "lucide-react";

type TrainsStripProps = {
  trains: readonly MergeTrainStatus[];
};

function memberSummary(train: MergeTrainStatus): string {
  const prs = train.members.flatMap((entry) =>
    entry.members.map((member) => `#${String(member.pr)}`),
  );
  return prs.join(", ");
}

function trainBadgeTone(state: MergeTrainStatus["state"]): string {
  if (state === "merged") return "ok";
  if (state === "failed" || state === "unknown") return "bad";
  if (state === "bisected" || state === "cancelled") return "warn";
  return "active";
}

export function MergeTrainsStrip({ trains }: TrainsStripProps) {
  if (trains.length === 0) return null;
  const visible = trains.slice(0, 6);
  return (
    <section className="mq-trains" aria-label="Merge trains">
      <header className="mq-trains-title">
        <Layers size={15} aria-hidden />
        <strong>Merge trains</strong>
        <span>{trains.length} tracked</span>
      </header>
      <ul className="mq-trains-list">
        {visible.map((train) => {
          const ciUrl = train.mainPipeline?.url ?? train.pipelineUrl;
          const includedCount = train.members.filter(
            (m) => m.status === "included" || m.status === "landed",
          ).length;
          const evictedCount = train.members.filter(
            (m) => m.status === "evicted_conflict",
          ).length;
          return (
            <li
              key={train.id}
              className="mq-train-entry"
              data-tone={trainBadgeTone(train.state)}
            >
              <div className="mq-train-top">
                <span className="mq-train-id">
                  <GitMerge size={14} aria-hidden />
                  <b>{train.id}</b>
                  <span className="mq-train-phase">{train.state}</span>
                </span>
                {train.parentTrainId === null ? null : (
                  <span className="mq-train-bisect">
                    <Split size={12} aria-hidden /> from {train.parentTrainId}
                  </span>
                )}
              </div>
              <div className="mq-train-prs" title={memberSummary(train)}>
                {includedCount} batch{includedCount === 1 ? "" : "es"}:{" "}
                {memberSummary(train)}
                {evictedCount > 0 ? ` (${String(evictedCount)} evicted)` : ""}
              </div>
              <div className="mq-train-foot">
                <span className="mq-train-base">
                  <GitBranch size={12} aria-hidden />
                  <code>{train.baseSha.slice(0, 7)}</code>
                </span>
                {ciUrl === undefined ? null : (
                  <a href={ciUrl} target="_blank" rel="noreferrer">
                    <SquareTerminal size={12} aria-hidden /> CI
                    <ArrowUpRight size={11} aria-hidden />
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
