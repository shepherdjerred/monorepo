/**
 * Compact Hub Home card summarizing security coverage and open critical/high
 * findings across projects.
 */
import {
  ButtonLink,
  FigureStrip,
  Section,
  State,
  type Figure,
} from "@shepherdjerred/console-ui";
import { routerHrefLink, RouterLink } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { FindingSummary, ProjectSummary } from "#shared/contract.ts";
import { findingsQuery, projectsQuery } from "#client/api.ts";
import { formatCoverage, sortFindings } from "#client/format.ts";
import { useSecurityStream } from "#client/live.ts";
import {
  allFindingsPath,
  findingDetailPath,
  SECURITY_BASE_PATH,
} from "#client/paths.ts";
import { SecurityLoadError, SecurityRefreshWarning } from "#client/ui.tsx";
import "./security.css";

export function SecurityHomeCardView({
  projects,
  findings,
}: {
  readonly projects: readonly ProjectSummary[];
  readonly findings: readonly FindingSummary[];
}): React.JSX.Element {
  if (projects.length === 0) {
    return (
      <State kind="empty">
        No security projects mapped yet. Open Security to create one.
      </State>
    );
  }

  const totalPoints = projects.reduce((sum, item) => sum + item.pointCount, 0);
  const verifiedPoints = projects.reduce(
    (sum, item) => sum + item.verifiedPointCount,
    0,
  );
  const stalePoints = projects.reduce(
    (sum, item) => sum + item.stalePointCount,
    0,
  );
  const openFindings = projects.reduce(
    (sum, item) => sum + item.openFindingCount,
    0,
  );
  const highCritCount = projects.reduce(
    (sum, item) => sum + item.highCriticalFindingCount,
    0,
  );
  const pct = totalPoints === 0 ? 0 : (verifiedPoints / totalPoints) * 100;
  const topFinding = sortFindings(findings).find(
    (item) => item.severity === "critical" || item.severity === "high",
  );

  const figures: Figure[] = [
    {
      label: "Verified",
      value: formatCoverage(pct),
      hint: `${String(verifiedPoints)}/${String(totalPoints)} points`,
      href: SECURITY_BASE_PATH,
    },
    {
      label: "Stale",
      value: stalePoints,
      ...(stalePoints > 0 ? { severity: "warning" as const } : {}),
      href: SECURITY_BASE_PATH,
    },
    {
      label: "High / critical",
      value: highCritCount,
      hint: `${String(openFindings)} open total`,
      ...(highCritCount > 0
        ? { severity: "error" as const }
        : openFindings > 0
          ? { severity: "warning" as const }
          : {}),
      href:
        topFinding === undefined
          ? allFindingsPath()
          : findingDetailPath(topFinding.projectSlug, topFinding.identifier),
    },
    {
      label: "Projects",
      value: projects.length,
      href: SECURITY_BASE_PATH,
    },
  ];

  return (
    <FigureStrip
      label="Security overview"
      figures={figures}
      renderLink={routerHrefLink}
    />
  );
}

export function SecurityHomeCard(): React.JSX.Element {
  const projectsResult = useQuery(projectsQuery());
  const findingsResult = useQuery(
    findingsQuery({ focusMode: true, limit: 50 }),
  );
  const projects = Loaded.fromQueryOutcome(projectsResult);
  const findings = Loaded.fromQueryOutcome(findingsResult);
  useSecurityStream(null, Loaded.getOrElse(projects, null) !== null);

  return (
    <Section
      title={<RouterLink href={SECURITY_BASE_PATH}>Security</RouterLink>}
      actions={
        <ButtonLink render={<RouterLink href={allFindingsPath()} />}>
          All findings
        </ButtonLink>
      }
    >
      <LoadingBlock
        values={{ projects, findings }}
        fallback={<State kind="loading">Loading security overview…</State>}
        renderError={(errors) => (
          <SecurityLoadError
            message={`Security overview unavailable: ${Loaded.messageOf(errors[0].error)}`}
            fetching={projects.fetching || findings.fetching}
            retry={() => {
              void projectsResult.refetch();
              void findingsResult.refetch();
            }}
          />
        )}
      >
        {({ projects: projectList, findings: findingList }, meta) => (
          <>
            <SecurityRefreshWarning errors={meta.errors} />
            <SecurityHomeCardView
              projects={projectList}
              findings={findingList}
            />
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}
