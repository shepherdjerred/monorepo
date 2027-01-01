/**
 * Shared project shell header for `/security/$project/*` views:
 * HeaderBar with project title, NavTabs, live SSE StatusDot, project switcher
 * Select, "+ New project" dialog, and contextual primary action.
 */
import {
  Button,
  HeaderBar,
  NavTabs,
  Select,
  ShortcutSheet,
  ToastProvider,
  createShortcutRegistry,
  type Shortcut,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import { routerHrefLink } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { actingActor, projectsQuery, viewerQuery } from "#client/api.ts";
import { ProjectFormDialog } from "#client/dialogs/dialogs.tsx";
import { useSecurityStream } from "#client/live.ts";
import {
  allFindingsPath,
  projectFindingsPath,
  projectLearningsPath,
  projectScansPath,
  projectSettingsPath,
  projectSurfacePath,
  projectTriagePath,
} from "#client/paths.ts";
import { LiveStatus } from "#client/ui.tsx";
import "./security.css";

const securityShortcuts = createShortcutRegistry({
  groups: ["Navigation", "General"],
});

function focusSecuritySearch(
  root: ParentNode | undefined = typeof document === "undefined"
    ? undefined
    : document,
): boolean {
  if (root === undefined) return false;
  const input = root.querySelector<HTMLInputElement>(
    'main input[type="search"], input[type="search"]',
  );
  if (input === null) return false;
  input.focus();
  input.select();
  return true;
}

export function registerSecurityShortcuts(
  registry: ShortcutRegistry,
  handlers: {
    readonly projectSlug?: string | undefined;
    readonly navigate: (href: string) => void;
    readonly openShortcuts: () => void;
    readonly focusSearch?: () => boolean;
  },
): () => void {
  const focusSearch = handlers.focusSearch ?? (() => focusSecuritySearch());
  const navShortcuts: Shortcut[] =
    handlers.projectSlug === undefined
      ? [
          {
            id: "sec-nav-all-findings",
            keys: "g f",
            description: "Go to All findings",
            group: "Navigation",
            run: () => {
              handlers.navigate(allFindingsPath());
            },
          },
        ]
      : [
          {
            id: "sec-nav-surface",
            keys: "g s",
            description: "Go to Attack surface",
            group: "Navigation",
            run: () => {
              handlers.navigate(projectSurfacePath(handlers.projectSlug ?? ""));
            },
          },
          {
            id: "sec-nav-findings",
            keys: "g f",
            description: "Go to Findings",
            group: "Navigation",
            run: () => {
              handlers.navigate(
                projectFindingsPath(handlers.projectSlug ?? ""),
              );
            },
          },
          {
            id: "sec-nav-scans",
            keys: "g h",
            description: "Go to Scan history",
            group: "Navigation",
            run: () => {
              handlers.navigate(projectScansPath(handlers.projectSlug ?? ""));
            },
          },
          {
            id: "sec-nav-learnings",
            keys: "g l",
            description: "Go to Learnings",
            group: "Navigation",
            run: () => {
              handlers.navigate(
                projectLearningsPath(handlers.projectSlug ?? ""),
              );
            },
          },
          {
            id: "sec-nav-settings",
            keys: "g ,",
            description: "Go to Settings",
            group: "Navigation",
            run: () => {
              handlers.navigate(
                projectSettingsPath(handlers.projectSlug ?? ""),
              );
            },
          },
          {
            id: "sec-nav-all-findings",
            keys: "g a",
            description: "Go to All findings",
            group: "Navigation",
            run: () => {
              handlers.navigate(allFindingsPath());
            },
          },
        ];

  return registry.register([
    ...navShortcuts,
    {
      id: "sec-focus-search",
      keys: "/",
      description: "Focus search",
      group: "General",
      run: () => focusSearch(),
    },
    {
      id: "sec-command-palette",
      keys: "Mod+K",
      description: "Open command palette",
      group: "General",
    },
    {
      id: "sec-help",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "General",
      run: () => {
        handlers.openShortcuts();
      },
    },
  ]);
}

export function SecurityShellOverlays({
  projectSlug,
  children,
}: {
  readonly projectSlug?: string | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  const navigate = useNavigate();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const openShortcuts = useCallback((): void => {
    setShortcutsOpen(true);
  }, []);

  const navigateHref = useCallback(
    (href: string): void => {
      void navigate({ href });
    },
    [navigate],
  );

  const shortcutsRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node === null) return;
      return registerSecurityShortcuts(securityShortcuts, {
        projectSlug,
        navigate: navigateHref,
        openShortcuts,
      });
    },
    [projectSlug, navigateHref, openShortcuts],
  );

  return (
    <ToastProvider>
      <span ref={shortcutsRef} hidden />
      <ShortcutSheet
        registry={securityShortcuts}
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
      />
      {children}
    </ToastProvider>
  );
}

export type ProjectTab =
  | "overview"
  | "decisions"
  | "surface"
  | "findings"
  | "scans"
  | "learnings"
  | "settings";

function projectTabPath(projectSlug: string, tab: ProjectTab): string {
  switch (tab) {
    case "overview":
    case "decisions":
      return projectTriagePath(projectSlug, tab);
    case "surface": {
      return projectSurfacePath(projectSlug);
    }
    case "findings": {
      return projectFindingsPath(projectSlug);
    }
    case "scans": {
      return projectScansPath(projectSlug);
    }
    case "learnings": {
      return projectLearningsPath(projectSlug);
    }
    case "settings": {
      return projectSettingsPath(projectSlug);
    }
  }
}

export function SecurityProjectShell({
  projectSlug,
  tab,
  title,
  counts,
  actions,
  children,
}: {
  readonly projectSlug: string;
  readonly tab: ProjectTab;
  readonly title?: string;
  readonly counts?: {
    readonly findings?: number;
    readonly scans?: number;
    readonly learnings?: number;
  };
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  const navigate = useNavigate();
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const projectsResult = useQuery(projectsQuery());
  const projects = Loaded.getOrElse(
    Loaded.fromQueryOutcome(projectsResult),
    null,
  );
  const viewerResult = useQuery(viewerQuery());
  const viewer = Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null);
  const actor = actingActor(viewer);
  const stream = useSecurityStream(projectSlug, true);

  const currentProject = projects?.find((item) => item.slug === projectSlug);
  const displayTitle = title ?? currentProject?.name ?? projectSlug;

  const findingsCount = counts?.findings ?? currentProject?.openFindingCount;
  const scansCount = counts?.scans ?? currentProject?.scanCount;
  const learningsCount = counts?.learnings ?? currentProject?.learningCount;

  const navItems = [
    {
      href: projectTriagePath(projectSlug, "overview"),
      label: "Overview",
      current: tab === "overview",
    },
    {
      href: projectFindingsPath(projectSlug),
      label: "Findings",
      ...(findingsCount === undefined ? {} : { count: findingsCount }),
      current: tab === "findings",
    },
    {
      href: projectTriagePath(projectSlug, "decisions"),
      label: "Decisions",
      current: tab === "decisions",
    },
    {
      href: projectSurfacePath(projectSlug),
      label: "Attack surface",
      current: tab === "surface",
    },
    {
      href: projectScansPath(projectSlug),
      label: "Scan history",
      ...(scansCount === undefined ? {} : { count: scansCount }),
      current: tab === "scans",
    },
    {
      href: projectLearningsPath(projectSlug),
      label: "Learnings",
      ...(learningsCount === undefined ? {} : { count: learningsCount }),
      current: tab === "learnings",
    },
    {
      href: projectSettingsPath(projectSlug),
      label: "Settings",
      current: tab === "settings",
    },
  ];

  const projectOptions = projects?.map((item) => ({
    value: item.slug,
    label: item.name,
  })) ?? [{ value: projectSlug, label: displayTitle }];

  return (
    <SecurityShellOverlays projectSlug={projectSlug}>
      <main>
        <HeaderBar
          title={displayTitle}
          titleId="main-heading"
          meta={<LiveStatus snapshot={stream} />}
          actions={
            <div className="sec-row-center">
              {projectOptions.length > 0 ? (
                <Select
                  label="Switch security project"
                  value={projectSlug}
                  options={projectOptions}
                  onValueChange={(nextSlug) => {
                    if (nextSlug !== projectSlug) {
                      void navigate({ href: projectTabPath(nextSlug, tab) });
                    }
                  }}
                />
              ) : null}
              <Button
                type="button"
                onClick={() => {
                  setNewProjectOpen(true);
                }}
              >
                <PlusIcon aria-hidden="true" />
                New project
              </Button>
              {actions}
            </div>
          }
        />
        <div className="sec-subnav">
          <NavTabs
            label="Security views"
            items={navItems}
            renderLink={routerHrefLink}
          />
        </div>
        {children}
        <ProjectFormDialog
          open={newProjectOpen}
          onOpenChange={setNewProjectOpen}
          actor={actor}
          onSaved={(created) => {
            void navigate({ href: projectSurfacePath(created.slug) });
          }}
        />
      </main>
    </SecurityShellOverlays>
  );
}
