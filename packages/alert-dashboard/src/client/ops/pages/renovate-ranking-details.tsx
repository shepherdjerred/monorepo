import type {
  RenovateRankedQueue,
  RenovateUpdateGroup,
  RenovateUpdateOption,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { formatInstant } from "#client/time.ts";
import { CandidateReleaseNotes } from "./renovate-drawer.tsx";
import { ExtLink } from "./renovate-helpers.tsx";
import {
  executionStatus,
  STATUS,
  versionRange,
  type RankedRow,
} from "./renovate-ranking-rows.ts";

function distinctOptions(group: RenovateUpdateGroup): RenovateUpdateOption[] {
  const selected = group.selected;
  return [
    ...new Map(
      group.alternatives
        .filter(
          ({ candidate, target }) =>
            selected?.candidate.id !== candidate.id ||
            versionRange(selected.target) !== versionRange(target),
        )
        .map((option) => [
          JSON.stringify([
            option.candidate.id,
            option.target.targetValue,
            option.target.digest,
          ]),
          option,
        ]),
    ).values(),
  ];
}

function AlternativeUpdates({
  group,
  dispositions,
  stale,
}: {
  readonly group: RenovateUpdateGroup;
  readonly dispositions: RenovateRankedQueue["dispositions"];
  readonly stale: boolean;
}): React.JSX.Element | null {
  const alternatives = distinctOptions(group);
  if (alternatives.length === 0) return null;
  return (
    <div className="eng-delta-box">
      <strong>
        {group.selected === undefined ? "Available targets" : "Other targets"}
      </strong>
      <ul>
        {alternatives.map(({ candidate, target }) => {
          const disposition = dispositions[candidate.id];
          return (
            <li
              key={JSON.stringify([
                candidate.id,
                target.targetValue,
                target.digest,
              ])}
            >
              <code>{versionRange(target)}</code>
              {" · "}
              {STATUS[executionStatus(candidate, disposition, stale)]}
              {disposition?.prUrl === undefined ? null : (
                <>
                  {" · "}
                  <ExtLink href={disposition.prUrl}>View PR</ExtLink>
                </>
              )}
              <p>
                {disposition?.reason ??
                  candidate.blockers[0] ??
                  candidate.bake.reason}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function RankingDetails({
  group,
  candidate,
  disposition,
  entries,
  dispositions,
  stale,
}: RankedRow & {
  readonly dispositions: RenovateRankedQueue["dispositions"];
  readonly stale: boolean;
}): React.JSX.Element {
  return (
    <div className="eng-delta-drawer eng-renovate-assessment">
      <div className="eng-delta-box">
        <strong>Assessment</strong>
        <p>{candidate.rationale}</p>
        <p>{candidate.bake.reason}</p>
        {disposition === undefined ? null : (
          <p>
            {disposition.reason}
            {" · "}
            <time dateTime={disposition.updatedAt}>
              {formatInstant(disposition.updatedAt)}
            </time>
          </p>
        )}
        {candidate.blockers.length === 0 ? null : (
          <ul>
            {candidate.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        )}
        {candidate.evidenceUrls.length === 0 ? null : (
          <ul className="eng-renovate-evidence">
            {[...new Set(candidate.evidenceUrls)].map((href) => {
              const url = new URL(href);
              return (
                <li key={href}>
                  <ExtLink href={href}>
                    {url.hostname}
                    {url.pathname}
                  </ExtLink>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="eng-delta-box">
        <strong>Target changes</strong>
        <ul>
          {candidate.targets.map((target) => (
            <li
              key={`${target.filePath}:${target.packageName}:${target.targetValue}:${target.digest ?? ""}`}
            >
              <code className="eng-renovate-code">{target.filePath}</code>
              {" · "}
              {target.packageName}{" "}
              <code className="eng-renovate-code">
                {target.currentValue ?? "Unpinned"}
              </code>
              {" → "}
              <code className="eng-renovate-code">{target.targetValue}</code>
              {target.digest === null ? null : (
                <>
                  {" "}
                  <code className="eng-renovate-code">{target.digest}</code>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      {group.selected === undefined ? null : (
        <CandidateReleaseNotes entries={entries} />
      )}
      <AlternativeUpdates
        group={group}
        dispositions={dispositions}
        stale={stale}
      />
    </div>
  );
}
