import { trpcErrorMessage } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import {
  Banner,
  Button,
  Checkbox,
  CopyButton,
  DataTable,
  formatCount,
  HeaderBar,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import type { ProjectSummary, UpdateProjectInput } from "#shared/contract.ts";
import { NewProjectDialog } from "./project-dialogs.tsx";
import { useTRPC } from "./trpc.ts";

const RETENTION_CHOICES: readonly number[] = [10, 25, 50, 100, 250, 500, 1000];

export type ProjectsViewProps = {
  readonly projects: readonly ProjectSummary[];
  readonly updatingProjectId?: number | null;
  readonly isRefreshing?: boolean;
  readonly mutationError?: string | null;
  readonly onUpdateProject: (id: number, patch: UpdateProjectInput) => void;
  readonly onOpenCreateDialog: () => void;
  readonly onRefresh: () => void;
};

function retentionChoices(current: number): readonly number[] {
  return RETENTION_CHOICES.includes(current)
    ? RETENTION_CHOICES
    : [current, ...RETENTION_CHOICES].sort((left, right) => left - right);
}

function projectColumns(
  updatingProjectId: number | null,
  onUpdateProject: ProjectsViewProps["onUpdateProject"],
): readonly DataTableColumn<ProjectSummary>[] {
  return [
    {
      key: "id",
      header: "ID",
      render: (project) => (
        <span className="ui-mono ui-muted">{project.id}</span>
      ),
    },
    {
      key: "name",
      header: "Name",
      render: (project) => (
        <>
          <RouterLink
            className="er-link ui-strong"
            href={`/projects/${encodeURIComponent(project.slug)}`}
          >
            {project.name}
          </RouterLink>{" "}
          <span className="ui-mono ui-muted">{project.slug}</span>
        </>
      ),
    },
    {
      key: "dsn",
      header: "Public DSN",
      render: (project) => (
        <span className="er-dsn-cell">
          <code className="ui-mono">{project.dsn}</code>
          <CopyButton
            text={project.dsn}
            label={`Copy DSN for ${project.name}`}
          />
        </span>
      ),
    },
    {
      key: "alerts",
      header: "Alert policy",
      render: (project) => (
        <span className="er-policy-group">
          <Checkbox
            label="New issue"
            disabled={updatingProjectId === project.id}
            checked={project.alertOnNewIssue}
            onCheckedChange={(checked) => {
              onUpdateProject(project.id, { alertOnNewIssue: checked });
            }}
          />
          <Checkbox
            label="Regression"
            disabled={updatingProjectId === project.id}
            checked={project.alertOnRegression}
            onCheckedChange={(checked) => {
              onUpdateProject(project.id, { alertOnRegression: checked });
            }}
          />
        </span>
      ),
    },
    {
      key: "retention",
      header: "Retention",
      render: (project) => (
        <select
          className="ui-field-control ui-mono"
          aria-label={`Retention max events for ${project.name}`}
          disabled={updatingProjectId === project.id}
          value={String(project.retentionMaxEvents)}
          onChange={(event) => {
            const next = Number.parseInt(event.currentTarget.value, 10);
            if (Number.isFinite(next)) {
              onUpdateProject(project.id, { retentionMaxEvents: next });
            }
          }}
        >
          {retentionChoices(project.retentionMaxEvents).map((choice) => (
            <option key={choice} value={String(choice)}>
              {`${String(choice)} events`}
            </option>
          ))}
        </select>
      ),
    },
    {
      key: "open",
      header: "Open",
      align: "right",
      render: (project) =>
        project.unresolvedCount === 0 ? (
          <span className="ui-zero">0</span>
        ) : (
          formatCount(project.unresolvedCount)
        ),
    },
  ];
}

export function ProjectsView(props: ProjectsViewProps): React.JSX.Element {
  const {
    projects,
    updatingProjectId = null,
    isRefreshing = false,
    mutationError = null,
  } = props;
  const columns = useMemo(
    () => projectColumns(updatingProjectId, props.onUpdateProject),
    [updatingProjectId, props.onUpdateProject],
  );

  return (
    <main id="main">
      <title>Projects &amp; DSNs · Errors</title>
      <HeaderBar
        titleId="main-heading"
        title="Projects & DSNs"
        meta={`${formatCount(projects.length)} ${projects.length === 1 ? "project" : "projects"}`}
        actions={
          <>
            <Button variant="primary" onClick={props.onOpenCreateDialog}>
              <PlusIcon aria-hidden="true" />
              New project
            </Button>
            <Button disabled={isRefreshing} onClick={props.onRefresh}>
              <RefreshCwIcon aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
      />

      {mutationError === null ? null : (
        <Banner severity="error" role="alert">
          {mutationError}
        </Banner>
      )}

      {projects.length === 0 ? (
        <State kind="empty">
          No projects configured yet. Click + New project to issue a DSN.
        </State>
      ) : (
        <DataTable
          caption="Projects and DSNs"
          hideCaption
          rows={projects}
          rowKey={(project) => String(project.id)}
          columns={columns}
        />
      )}
    </main>
  );
}

export function ProjectsPage(): React.JSX.Element {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);

  const projectsQuery = useQuery(trpc.projects.list.queryOptions());

  const refreshProjects = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.overview.pathKey() }),
    ]);
  };

  const createMutation = useMutation(
    trpc.projects.create.mutationOptions({
      onSuccess: async () => {
        setCreateOpen(false);
        await refreshProjects();
      },
    }),
  );

  const updateMutation = useMutation(
    trpc.projects.update.mutationOptions({ onSuccess: refreshProjects }),
  );

  return (
    <PageRead
      state={Loaded.fromQuery(projectsQuery)}
      title={"Projects & DSNs"}
      loading="Loading projects…"
      retry={() => {
        void projectsQuery.refetch();
      }}
    >
      {(data) => (
        <>
          <ProjectsView
            projects={data.items}
            updatingProjectId={
              updateMutation.isPending
                ? Number(updateMutation.variables.idOrSlug)
                : null
            }
            isRefreshing={projectsQuery.isFetching}
            mutationError={
              updateMutation.isError
                ? trpcErrorMessage(
                    updateMutation.error,
                    "Unable to update project",
                  )
                : null
            }
            onUpdateProject={(id, patch) => {
              updateMutation.mutate({ idOrSlug: String(id), ...patch });
            }}
            onOpenCreateDialog={() => {
              setCreateOpen(true);
            }}
            onRefresh={() => {
              void projectsQuery.refetch();
            }}
          />
          <NewProjectDialog
            key={String(createOpen)}
            open={createOpen}
            isSubmitting={createMutation.isPending}
            errorMessage={
              createMutation.isError
                ? trpcErrorMessage(
                    createMutation.error,
                    "Unable to create project",
                  )
                : null
            }
            onOpenChange={setCreateOpen}
            onSubmit={(input) => {
              createMutation.mutate(input);
            }}
          />
        </>
      )}
    </PageRead>
  );
}
