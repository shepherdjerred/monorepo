import { Section, State, RelativeTime } from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { FindingSummary } from "#shared/contract.ts";
import { projectQuery } from "#client/api.ts";
import { briefingQuery } from "#client/triage/briefing-query.ts";
import { SecurityProjectShell } from "#client/layout.tsx";
import {
  disposition,
  sortFindings,
  FINDING_STATUS_LABEL,
} from "#client/format.ts";
import {
  projectFindingsPath,
  projectSurfacePath,
  projectTriagePath,
  findingDetailPath,
} from "#client/paths.ts";
import {
  SecurityLoadError,
  SecurityRefreshWarning,
  FindingSeverityGlyph,
} from "#client/ui.tsx";
import { AssessmentPanel } from "#client/triage/assessment.tsx";

function BriefRow({
  finding,
  showDecision = false,
  compact = false,
}: {
  readonly finding: FindingSummary;
  readonly showDecision?: boolean;
  readonly compact?: boolean;
}) {
  const decision = finding.decisions?.[0];
  return (
    <div className="sec-brief-row">
      <div className="sec-row-center ui-muted">
        <FindingSeverityGlyph severity={finding.severity} />
        <span className="ui-mono">{finding.identifier}</span>
        <span>{finding.submoduleName}</span>
        {compact ? <span>{FINDING_STATUS_LABEL[finding.status]}</span> : null}
        {finding.decisionStale === true ? (
          <span>Evidence changed · review again</span>
        ) : decision?.action === "prioritize" ? (
          <span>Prioritized</span>
        ) : null}
        {finding.reassessmentRequested === true
          ? "Reassessment requested"
          : null}
        <RelativeTime value={finding.updatedAt} />
      </div>
      <strong className="sec-brief-title">
        <RouterLink
          href={findingDetailPath(finding.projectSlug, finding.identifier)}
        >
          {finding.title}
        </RouterLink>
      </strong>
      {compact || !finding.impact ? null : <div>{finding.impact}</div>}
      {showDecision && decision !== undefined ? (
        <div>
          {decision.action} · {decision.rationale}
          {decision.until === null
            ? null
            : ` · Revisit ${new Date(decision.until).toLocaleString()}`}
        </div>
      ) : null}
    </div>
  );
}

export function Briefing({
  rows,
  projectSlug,
  decisions,
  now,
}: {
  readonly rows: readonly FindingSummary[];
  readonly projectSlug: string;
  readonly decisions: boolean;
  readonly now: number;
}) {
  const ordered = sortFindings(rows);
  const review = ordered.filter((row) => disposition(row, now) === "review");
  const work = ordered.filter((row) =>
    ["priority", "work"].includes(disposition(row, now)),
  );
  const history = ordered
    .filter((row) => (row.decisions?.length ?? 0) > 0)
    .toSorted((a, b) =>
      (b.decisions?.[0]?.at ?? "").localeCompare(a.decisions?.[0]?.at ?? ""),
    );
  const changes = ordered
    .filter(
      (row) => row.status === "fixed" || row.reassessmentRequested === true,
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 3);
  return (
    <>
      <Section
        title="Needs your decision"
        {...(review.length > 0 ? { count: review.length } : {})}
        actions={
          decisions ? null : (
            <RouterLink href={projectTriagePath(projectSlug, "decisions")}>
              All decisions
            </RouterLink>
          )
        }
      >
        {review.length === 0 ? (
          <div className="ui-section-body">No pending decisions.</div>
        ) : (
          review
            .slice(0, decisions ? review.length : 3)
            .map((row) => <BriefRow key={row.id} finding={row} showDecision />)
        )}
      </Section>
      {decisions ? (
        <Section title="Recorded decisions">
          {history.length === 0 ? (
            <State kind="empty">No decisions recorded yet.</State>
          ) : (
            history.map((row) => (
              <BriefRow key={row.id} finding={row} compact showDecision />
            ))
          )}
        </Section>
      ) : (
        <>
          <Section
            title="What to work on"
            actions={
              <RouterLink href={projectFindingsPath(projectSlug)}>
                All findings
              </RouterLink>
            }
          >
            {work.length === 0 ? (
              <div className="ui-section-body">
                No other work is currently prioritized.
              </div>
            ) : (
              work
                .slice(0, 5)
                .map((row) => <BriefRow key={row.id} finding={row} />)
            )}
          </Section>
          {changes.length === 0 ? null : (
            <Section title="Fixes and reassessments">
              {changes.map((row) => (
                <BriefRow key={row.id} finding={row} compact />
              ))}
            </Section>
          )}
        </>
      )}
    </>
  );
}

function Coverage({ projectSlug }: { readonly projectSlug: string }) {
  const query = useQuery(projectQuery(projectSlug));
  const project = Loaded.fromQueryOutcome(query);
  return (
    <Section
      title="Coverage"
      actions={
        <RouterLink href={projectSurfacePath(projectSlug)}>
          Inspect map
        </RouterLink>
      }
    >
      <LoadingBlock
        values={{ project }}
        fallback={<State kind="loading">Checking audit coverage…</State>}
        renderError={() => (
          <State kind="error">Audit coverage unavailable.</State>
        )}
      >
        {({ project: entry }, meta) => (
          <div className="ui-section-body">
            <SecurityRefreshWarning errors={meta.errors} />
            {entry.pointCount === 0
              ? "No security points mapped."
              : `${String(entry.verifiedPointCount)} of ${String(entry.pointCount)} security points verified. ${String(entry.stalePointCount)} stale, ${String(entry.unverifiedPointCount)} unverified.`}
          </div>
        )}
      </LoadingBlock>
      <AssessmentPanel projectSlug={projectSlug} compact />
    </Section>
  );
}

export function ProjectTriagePage({
  projectSlug,
  tab,
}: {
  readonly projectSlug: string;
  readonly tab: "overview" | "decisions";
}) {
  const query = useQuery(briefingQuery(projectSlug));
  const findings = Loaded.fromQueryOutcome(query);
  return (
    <SecurityProjectShell projectSlug={projectSlug} tab={tab}>
      <title>{`${tab === "overview" ? "Overview" : "Decisions"} · ${projectSlug} · Security · Hub`}</title>
      <LoadingBlock
        values={{ findings }}
        fallback={<State kind="loading">Loading briefing…</State>}
        renderError={(errors) => (
          <SecurityLoadError
            message={Loaded.messageOf(errors[0].error)}
            fetching={findings.fetching}
            retry={() => void query.refetch()}
          />
        )}
      >
        {({ findings: rows }, meta) => (
          <>
            <SecurityRefreshWarning errors={meta.errors} />
            <Briefing
              projectSlug={projectSlug}
              decisions={tab === "decisions"}
              rows={rows}
              now={query.dataUpdatedAt}
            />
          </>
        )}
      </LoadingBlock>
      {tab === "overview" ? <Coverage projectSlug={projectSlug} /> : null}
    </SecurityProjectShell>
  );
}
