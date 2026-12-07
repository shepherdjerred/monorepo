/**
 * `@shepherdjerred/security/hub-client`: the Hub client module.
 * Structurally satisfies Hub's `ClientModule`; every page loads lazily via
 * `queryComponent`.
 */
import { State } from "@shepherdjerred/console-ui";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { ShieldAlertIcon, ShieldIcon } from "lucide-react";
import {
  findingIdentifier,
  parseFindingNumber,
  SECURITY_MODULE_ID,
} from "#shared/contract.ts";
import { fetchFindingsForSearch, fetchProjectsForSearch } from "#client/api.ts";
import {
  FINDING_STATUS_LABEL,
  formatCoverage,
  SEVERITY_LABEL,
  sortFindings,
} from "#client/format.ts";
import {
  allFindingsPath,
  findingDetailPath,
  projectSurfacePath,
  SECURITY_BASE_PATH,
} from "#client/paths.ts";

const SecurityIndexPage = queryComponent(
  "security:SecurityIndexPage",
  async () => {
    const module = await import("#client/surface-page.tsx");
    return { default: module.SecurityIndexPage };
  },
);

const AllFindingsPage = queryComponent("security:AllFindingsPage", async () => {
  const module = await import("#client/findings-page.tsx");
  return { default: module.AllFindingsPage };
});

const ProjectSurfacePage = queryComponent(
  "security:ProjectSurfacePage",
  async () => {
    const module = await import("#client/surface-page.tsx");
    return { default: module.ProjectSurfacePage };
  },
);

const ProjectFindingsPage = queryComponent(
  "security:ProjectFindingsPage",
  async () => {
    const module = await import("#client/findings-page.tsx");
    return { default: module.ProjectFindingsPage };
  },
);

const FindingDetailPage = queryComponent(
  "security:FindingDetailPage",
  async () => {
    const module = await import("#client/finding-detail-page.tsx");
    return { default: module.FindingDetailPage };
  },
);

const ProjectScansPage = queryComponent(
  "security:ProjectScansPage",
  async () => {
    const module = await import("#client/scans-page.tsx");
    return { default: module.ProjectScansPage };
  },
);

const ProjectLearningsPage = queryComponent(
  "security:ProjectLearningsPage",
  async () => {
    const module = await import("#client/learnings-page.tsx");
    return { default: module.ProjectLearningsPage };
  },
);

const ProjectSettingsPage = queryComponent(
  "security:ProjectSettingsPage",
  async () => {
    const module = await import("#client/settings-page.tsx");
    return { default: module.ProjectSettingsPage };
  },
);

export const SecurityPages = {
  SecurityIndexPage,
  AllFindingsPage,
  ProjectSurfacePage,
  ProjectFindingsPage,
  FindingDetailPage,
  ProjectScansPage,
  ProjectLearningsPage,
  ProjectSettingsPage,
};

const SecurityHomeCard = queryComponent(
  "security:SecurityHomeCard",
  async () => {
    const module = await import("#client/home-card.tsx");
    return { default: module.SecurityHomeCard };
  },
  () => <State kind="loading">Loading…</State>,
);

const GROUP = "Security";
const MAX_RESULTS = 8;

export type SecuritySearchResult = {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly detail?: string;
  readonly to: string;
};

/**
 * Palette search: `SEC-N` jumps straight to the finding; other text matches
 * finding titles, CWEs, categories, and projects.
 */
export async function securityPaletteSearch(
  query: string,
  signal: AbortSignal,
): Promise<readonly SecuritySearchResult[]> {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  const findingNum = parseFindingNumber(trimmed);
  const needle = trimmed.toLowerCase();

  const [projects, rawFindings] = await Promise.all([
    fetchProjectsForSearch(signal),
    fetchFindingsForSearch(signal),
  ]);
  const findings = sortFindings(rawFindings);

  const findingMatches: SecuritySearchResult[] = findings
    .filter(
      (finding) =>
        finding.number === findingNum ||
        finding.identifier.toLowerCase() === needle ||
        finding.title.toLowerCase().includes(needle) ||
        (finding.cwe?.toLowerCase().includes(needle) ?? false) ||
        finding.category.toLowerCase().includes(needle),
    )
    .slice(0, MAX_RESULTS)
    .map((finding) => ({
      id: `finding-${finding.id}`,
      group: GROUP,
      label: `${finding.identifier} · ${finding.title}`,
      detail: `${SEVERITY_LABEL[finding.severity]} · ${FINDING_STATUS_LABEL[finding.status]} · ${finding.projectSlug}`,
      to: findingDetailPath(finding.projectSlug, finding.identifier),
    }));

  const projectMatches: SecuritySearchResult[] = projects
    .filter(
      (project) =>
        project.slug.toLowerCase().includes(needle) ||
        project.name.toLowerCase().includes(needle),
    )
    .slice(0, 4)
    .map((project) => {
      const pct =
        project.pointCount === 0
          ? 0
          : (project.verifiedPointCount / project.pointCount) * 100;
      return {
        id: `project-${project.id}`,
        group: GROUP,
        label: project.name,
        detail: `Attack surface · ${formatCoverage(pct)} verified · ${String(project.openFindingCount)} open`,
        to: projectSurfacePath(project.slug),
      };
    });

  const combined = [...findingMatches, ...projectMatches].slice(0, MAX_RESULTS);
  if (
    findingNum !== null &&
    !findingMatches.some((match) =>
      match.label.startsWith(`${findingIdentifier(findingNum)} `),
    )
  ) {
    const fallbackProject = projects[0]?.slug;
    if (fallbackProject !== undefined) {
      return [
        {
          id: `jump-sec-${String(findingNum)}`,
          group: GROUP,
          label: `Open ${findingIdentifier(findingNum)}`,
          detail: "Direct finding lookup",
          to: findingDetailPath(fallbackProject, findingIdentifier(findingNum)),
        },
        ...combined,
      ].slice(0, MAX_RESULTS);
    }
  }
  return combined;
}

export const securityHubClient = {
  id: SECURITY_MODULE_ID,
  title: "Security",
  icon: ShieldIcon,
  basePath: SECURITY_BASE_PATH,
  nav: [
    {
      label: "Attack surface",
      title: "Security attack surface",
      group: "Security",
      icon: ShieldIcon,
      path: "",
      keywords: ["security", "attack surface", "surface", "points", "audit"],
    },
    {
      label: "Findings",
      title: "Security findings",
      group: "Security",
      icon: ShieldAlertIcon,
      path: "findings",
      keywords: ["security", "findings", "vulnerabilities", "cwe", "sec"],
    },
  ],
  commands: [
    {
      id: "attack-surface",
      label: "Attack surface",
      icon: ShieldIcon,
      keywords: ["security", "attack surface", "map", "points"],
      run: ({ navigate }: { readonly navigate: (to: string) => void }) => {
        navigate(SECURITY_BASE_PATH);
      },
    },
    {
      id: "security-findings",
      label: "Security findings",
      icon: ShieldAlertIcon,
      keywords: ["security", "findings", "vulnerabilities", "cwe", "sec"],
      run: ({ navigate }: { readonly navigate: (to: string) => void }) => {
        navigate(allFindingsPath());
      },
    },
  ],
  search: securityPaletteSearch,
  homeCards: [{ id: "overview", card: SecurityHomeCard }],
};
