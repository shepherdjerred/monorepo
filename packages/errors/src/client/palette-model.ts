import {
  nextThemePreference,
  type PaletteCommand,
  type PaletteSections,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ActivityIcon,
  AlertCircleIcon,
  ExternalLinkIcon,
  FolderIcon,
  FolderKeyIcon,
  RotateCcwIcon,
  SunMoonIcon,
  TagIcon,
} from "lucide-react";
import type {
  IssueListItem,
  IssueListResponse,
  ProjectSummary,
} from "#shared/contract.ts";

/** What a palette command may act on when it runs. */
export type PaletteContext = {
  readonly navigate: (to: string) => void;
  readonly theme: ThemeStore;
};

type ErrorsPaletteCommand = PaletteCommand<PaletteContext>;

type Destination = {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly keywords: string;
  readonly icon: ErrorsPaletteCommand["icon"];
};

function goTo({
  id,
  label,
  path,
  keywords,
  icon,
}: Destination): ErrorsPaletteCommand {
  return {
    id,
    label,
    detail: path,
    keywords,
    icon,
    run: ({ navigate }) => {
      navigate(path);
    },
  };
}

export function buildStaticSections(
  projects: readonly ProjectSummary[],
  preference: string,
  theme: ThemeStore,
): PaletteSections<PaletteContext> {
  const triage = [
    goTo({
      id: "nav-overview",
      label: "Overview",
      path: "/",
      keywords: "home dashboard summary attention",
      icon: ActivityIcon,
    }),
    goTo({
      id: "nav-unresolved",
      label: "Unresolved issues",
      path: "/issues",
      keywords: "inbox open triage errors bugs",
      icon: AlertCircleIcon,
    }),
    goTo({
      id: "nav-regressed",
      label: "Regressed issues",
      path: "/issues?tab=regressed",
      keywords: "regressions reopened",
      icon: RotateCcwIcon,
    }),
    goTo({
      id: "nav-releases",
      label: "Releases",
      path: "/releases",
      keywords: "versions deploys tags",
      icon: TagIcon,
    }),
    goTo({
      id: "nav-projects",
      label: "Projects & DSNs",
      path: "/projects",
      keywords: "dsn keys ingest retention alerts settings",
      icon: FolderKeyIcon,
    }),
  ];

  const projectItems = projects.map((project): ErrorsPaletteCommand => ({
    id: `project-${project.slug}`,
    label: project.name,
    detail: `${project.slug} · ${String(project.unresolvedCount)} open`,
    keywords: `project ${project.slug} ${project.name}`,
    icon: FolderIcon,
    run: ({ navigate }) => {
      navigate(`/projects/${encodeURIComponent(project.slug)}`);
    },
  }));

  const commands: readonly ErrorsPaletteCommand[] = [
    {
      id: "cmd-theme",
      label: `Cycle theme (${preference} → ${nextThemePreference(theme.getPreference())})`,
      detail: "Appearance",
      keywords: "theme dark light system mode color",
      icon: SunMoonIcon,
      run: (context) => {
        context.theme.setThemePreference(
          nextThemePreference(context.theme.getPreference()),
        );
      },
    },
  ];

  const consoles = CONSOLE_LINKS.map((link): ErrorsPaletteCommand => ({
    id: `console-${link.id}`,
    label: `Open ${link.label}`,
    detail: link.group,
    keywords: `console app tool ${link.id} ${link.label} ${link.group}`,
    icon: ExternalLinkIcon,
    run: () => {
      globalThis.location.assign(link.url);
    },
  }));

  return [
    { heading: "Triage", items: triage },
    ...(projectItems.length > 0
      ? [{ heading: "Projects", items: projectItems }]
      : []),
    { heading: "Commands", items: commands },
    { heading: "Consoles", items: consoles },
  ];
}

export function issueToPaletteCommand(
  issue: IssueListItem,
): ErrorsPaletteCommand {
  const headline =
    issue.value.length > 0 ? `${issue.type}: ${issue.value}` : issue.type;
  const issueRef = issue.identifier ?? issue.id;
  const href = `/issues/${encodeURIComponent(issueRef)}`;
  const keywords = [
    issue.identifier,
    issue.id,
    issue.type,
    issue.value,
    issue.projectSlug,
    issue.projectName,
    issue.transaction,
    issue.trackerIssueIdentifier ?? undefined,
  ]
    .flatMap((part) => (part !== undefined && part.length > 0 ? [part] : []))
    .join(" ");
  return {
    id: `issue-${issue.id}`,
    label: headline,
    detail:
      issue.identifier === undefined
        ? issue.projectSlug
        : `${issue.identifier} · ${issue.projectSlug}`,
    keywords,
    href,
    icon: AlertCircleIcon,
    run: ({ navigate }) => {
      navigate(href);
    },
  };
}

/** Local palette section for issues already loaded in the current session. */
export function buildLoadedIssuesSection(
  issues: readonly IssueListItem[],
): PaletteSections<PaletteContext> {
  return issues.length === 0
    ? []
    : [
        {
          heading: "Loaded issues",
          items: issues.map((issue) => issueToPaletteCommand(issue)),
        },
      ];
}

/** Lists issues for the palette (the `issues.list` procedure). */
export type IssueSearch = (
  input: { readonly q: string; readonly tab: "all"; readonly limit: number },
  signal: AbortSignal,
) => Promise<IssueListResponse>;

/** The palette's server search: issues matching what is typed. */
export async function loadIssueSections(
  searchIssues: IssueSearch,
  query: string,
  signal: AbortSignal,
): Promise<PaletteSections<PaletteContext>> {
  const result = await searchIssues(
    { q: query.trim(), tab: "all", limit: 8 },
    signal,
  );
  return result.items.length === 0
    ? []
    : [
        {
          heading: "Matching issues",
          items: result.items.map((issue) => issueToPaletteCommand(issue)),
        },
      ];
}
