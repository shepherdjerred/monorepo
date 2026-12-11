import { Chip } from "@shepherdjerred/console-ui";
import type {
  RenovateAttempt,
  RenovateCandidateEnrichment,
  RenovateVersionDelta,
} from "@shepherdjerred/ops-model/facets.ts";

import { age, formatInstant } from "#client/time.ts";
import { toneProps } from "#client/visuals/pill.ts";

import {
  evidenceBadge,
  evidenceWhy,
  HIGHLIGHT_CATEGORY_LABELS,
  isPrimaryLink,
  sortBestLinks,
} from "./renovate-evidence.ts";
import { ExtLink } from "./renovate-helpers.tsx";

function ReleaseLinksBar({
  delta,
}: {
  readonly delta: RenovateVersionDelta;
}): React.JSX.Element | null {
  if (delta.bestLinks !== undefined && delta.bestLinks.length > 0) {
    const sorted = sortBestLinks(delta.bestLinks);
    const [first, ...rest] = sorted;
    const hasHero = first !== undefined && isPrimaryLink(first);
    const secondary = hasHero ? rest : sorted;
    return (
      <div className="eng-delta-links" aria-label="Where to look">
        {hasHero ? (
          <ExtLink className="eng-delta-primary-link" href={first.url}>
            {first.label}
          </ExtLink>
        ) : null}
        {secondary.map((link) => (
          <ExtLink
            key={`${link.kind}:${link.url}`}
            className="eng-delta-link-chip"
            href={link.url}
          >
            {link.label}
          </ExtLink>
        ))}
      </div>
    );
  }

  if (delta.compareUrl === undefined && delta.releaseUrls.length === 0) {
    return null;
  }
  return (
    <div className="eng-delta-links" aria-label="Where to look">
      {delta.compareUrl === undefined ? null : (
        <ExtLink className="eng-delta-link-chip" href={delta.compareUrl}>
          Compare changes
        </ExtLink>
      )}
      {delta.releaseUrls.map((url, index) => (
        <ExtLink key={url} className="eng-delta-link-chip" href={url}>
          Release notes {index + 1}
        </ExtLink>
      ))}
    </div>
  );
}

function BreakingAndMigrationCallout({
  breakingChanges,
  migrationNotes,
}: {
  readonly breakingChanges: readonly string[];
  readonly migrationNotes: readonly string[] | undefined;
}): React.JSX.Element | null {
  const migrations = migrationNotes ?? [];
  if (breakingChanges.length === 0 && migrations.length === 0) return null;
  const calloutClass =
    breakingChanges.length > 0
      ? "eng-delta-callout eng-delta-callout-breaking"
      : "eng-delta-callout";
  return (
    <div className={calloutClass}>
      {breakingChanges.length === 0 ? null : (
        <>
          <strong>Breaking changes</strong>
          <ul className="eng-delta-list">
            {breakingChanges.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        </>
      )}
      {migrations.length === 0 ? null : (
        <>
          <strong>Migration notes</strong>
          <ul className="eng-delta-list">
            {migrations.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ReleaseHighlights({
  delta,
}: {
  readonly delta: RenovateVersionDelta;
}): React.JSX.Element | null {
  if (
    delta.categorizedHighlights !== undefined &&
    delta.categorizedHighlights.length > 0
  ) {
    return (
      <ul className="eng-delta-highlights">
        {delta.categorizedHighlights.map((item) => (
          <li
            key={`${item.category}:${item.text}`}
            className="eng-delta-highlight-item"
          >
            <span className="eng-delta-cat" data-cat={item.category}>
              {HIGHLIGHT_CATEGORY_LABELS[item.category]}
            </span>
            <span>{item.text}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (delta.highlights.length === 0) return null;
  return (
    <ul className="eng-delta-list">
      {delta.highlights.map((highlight) => (
        <li key={highlight}>{highlight}</li>
      ))}
    </ul>
  );
}

function SourcesTriedDisclosure({
  attempts,
}: {
  readonly attempts: readonly RenovateAttempt[] | undefined;
}): React.JSX.Element | null {
  if (attempts === undefined || attempts.length === 0) return null;
  return (
    <details className="eng-delta-attempts">
      <summary className="eng-delta-attempts-summary">
        Sources tried ({attempts.length})
      </summary>
      <ul className="eng-delta-attempts-list">
        {attempts.map((attempt, index) => (
          <li key={`${attempt.source}:${attempt.checkedAt}:${String(index)}`}>
            <span
              className="eng-delta-attempt-outcome"
              data-outcome={attempt.outcome}
            >
              {`[${attempt.outcome}]`}
            </span>{" "}
            <strong>{attempt.source}</strong>
            {" — "}
            {attempt.detail}
            {attempt.url === undefined ? null : (
              <>
                {" "}
                <ExtLink href={attempt.url}>Source</ExtLink>
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function ReleaseProvenanceFooter({
  entry,
}: {
  readonly entry: RenovateCandidateEnrichment;
}): React.JSX.Element {
  const checkedAt = entry.checkedAt ?? entry.delta?.generatedAt;
  return (
    <footer className="eng-delta-footer">
      <div className="eng-delta-footer-meta">
        <p className="eng-delta-why">{evidenceWhy(entry)}</p>
        {checkedAt === undefined ? null : (
          <span>
            Last checked{" "}
            <time dateTime={checkedAt} title={formatInstant(checkedAt)}>
              {age(checkedAt)}
            </time>
          </span>
        )}
      </div>
      <SourcesTriedDisclosure attempts={entry.delta?.attempts} />
    </footer>
  );
}

function ReleaseBody({
  delta,
}: {
  readonly delta: RenovateVersionDelta;
}): React.JSX.Element {
  const running = delta.runningVersion;
  const hasImpact =
    delta.repoRelevance.trim().length > 0 ||
    (running !== null && running.length > 0);
  return (
    <>
      {delta.headline === undefined ? null : (
        <p className="eng-delta-headline">{delta.headline}</p>
      )}
      {delta.summary.trim().length === 0 ? null : (
        <p className="eng-delta-summary">{delta.summary}</p>
      )}
      <BreakingAndMigrationCallout
        breakingChanges={delta.breakingChanges}
        migrationNotes={delta.migrationNotes}
      />
      <ReleaseHighlights delta={delta} />
      {hasImpact ? (
        <p>
          <strong>Monorepo impact</strong>
          {delta.repoRelevance.trim().length === 0
            ? null
            : ` ${delta.repoRelevance}`}
          {running === null || running.length === 0 ? null : (
            <>
              {delta.repoRelevance.trim().length === 0 ? " " : " · "}
              Deployed <code>{running}</code>
            </>
          )}
        </p>
      ) : null}
    </>
  );
}

function ReleaseNotesPackage({
  entry,
}: {
  readonly entry: RenovateCandidateEnrichment;
}): React.JSX.Element {
  const { delta } = entry;
  const badge = evidenceBadge(entry);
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
        <Chip {...toneProps(badge.tone)}>{badge.label}</Chip>
      </p>
      {delta === undefined ? null : (
        <>
          <ReleaseLinksBar delta={delta} />
          <ReleaseBody delta={delta} />
        </>
      )}
      <ReleaseProvenanceFooter entry={entry} />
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
