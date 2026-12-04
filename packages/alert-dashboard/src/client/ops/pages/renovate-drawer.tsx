import { Chip } from "@shepherdjerred/console-ui";
import type { RenovateCandidateEnrichment } from "@shepherdjerred/ops-model/facets.ts";

import { ExtLink } from "./renovate-helpers.tsx";

const EVIDENCE_STATE = {
  pending: "Summary pending",
  complete: "Summarized",
  partial: "Partial release evidence",
  unavailable: "Release evidence unavailable",
} as const;

function ReleaseNotesPackage({
  entry,
}: {
  readonly entry: RenovateCandidateEnrichment;
}): React.JSX.Element {
  const { delta, state } = entry;
  const current = [
    entry.currentVersion ?? delta?.pinnedVersion,
    entry.currentDigest,
  ]
    .filter(Boolean)
    .join(" · ");
  const target = [
    entry.targetVersion ?? delta?.targetVersion,
    entry.targetDigest,
  ]
    .filter(Boolean)
    .join(" · ");
  const running = delta?.runningVersion;
  return (
    <div
      className={`eng-delta-box${delta !== undefined && delta.breakingChanges.length > 0 ? " eng-delta-box-breaking" : ""}`}
    >
      <h4>{entry.packageName}</h4>
      <p className="eng-pill-row">
        {target.length === 0 ? null : (
          <code className="eng-renovate-code">
            {`${current.length === 0 ? "Unpinned" : current} → ${target}`}
          </code>
        )}
        <Chip>{EVIDENCE_STATE[state]}</Chip>
      </p>
      {running === null || running === undefined ? null : (
        <p>
          Deployed <code>{running}</code>
        </p>
      )}
      {delta === undefined ? null : (
        <>
          <p>{delta.summary}</p>
          {delta.highlights.length === 0 ? null : (
            <ul className="eng-delta-list">
              {delta.highlights.map((highlight) => (
                <li key={highlight}>{highlight}</li>
              ))}
            </ul>
          )}
          {delta.breakingChanges.length === 0 ? null : (
            <>
              <strong>Breaking changes</strong>
              <ul className="eng-delta-list">
                {delta.breakingChanges.map((change) => (
                  <li key={change}>{change}</li>
                ))}
              </ul>
            </>
          )}
          <p>
            <strong>Repository impact</strong> {delta.repoRelevance}
          </p>
          <div className="eng-pill-row">
            {delta.compareUrl === undefined ? null : (
              <ExtLink href={delta.compareUrl}>Compare changes</ExtLink>
            )}
            {delta.releaseUrls.map((url, index) => (
              <ExtLink key={url} href={url}>
                Release notes {index + 1}
              </ExtLink>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function CandidateReleaseNotes({
  entries,
}: {
  readonly entries: readonly RenovateCandidateEnrichment[] | undefined;
}): React.JSX.Element {
  return (
    <section className="eng-delta-drawer" aria-label="Release-note evidence">
      <h3 className="eng-renovate-evidence-heading">Release-note evidence</h3>
      {entries === undefined || entries.length === 0 ? (
        <p className="muted">Summary pending</p>
      ) : (
        entries.map((entry) => (
          <ReleaseNotesPackage
            key={JSON.stringify([
              entry.packageName,
              entry.currentVersion,
              entry.targetVersion,
              entry.currentDigest,
              entry.targetDigest,
            ])}
            entry={entry}
          />
        ))
      )}
    </section>
  );
}
