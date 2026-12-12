/**
 * Shared project shell header for `/security/$project/*` views:
 * HeaderBar with project title, NavTabs, live SSE StatusDot, project switcher
 * Select, "+ New project" dialog, and contextual primary action.
 */
import { Button, HeaderBar, NavTabs, Select } from "@shepherdjerred/console-ui";
import { routerHrefLink } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { actingActor, projectsQuery, viewerQuery } from "#client/api.ts";
import { ProjectFormDialog } from "#client/dialogs/dialogs.tsx";
import { useSecurityStream } from "#client/live.ts";
import {
  projectFindingsPath,
  projectLearningsPath,
  projectScansPath,
  projectSettingsPath,
  projectSurfacePath,
} from "#client/paths.ts";
import { LiveStatus } from "#client/ui.tsx";
import "./security.css";

export type ProjectTab =
  | "surface"
  | "findings"
  | "scans"
  | "learnings"
  | "settings";

function projectTabPath(projectSlug: string, tab: ProjectTab): string {
  switch (tab) {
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
      href: projectSurfacePath(projectSlug),
      label: "Attack surface",
      current: tab === "surface",
    },
    {
      href: projectFindingsPath(projectSlug),
      label: "Findings",
      ...(findingsCount === undefined ? {} : { count: findingsCount }),
      current: tab === "findings",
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
  );
}
