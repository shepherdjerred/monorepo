/**
 * Findings pages:
 * - `ProjectFindingsPage` (`/security/$project/findings`)
 * - `AllFindingsPage` (`/security/findings`)
 */
import {
  Button,
  FigureStrip,
  HeaderBar,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import type {
  FindingSummary,
  ProjectSummary,
  SubmoduleSummary,
} from "#shared/contract.ts";
import { findingsInfiniteQuery, projectsQuery } from "#client/api.ts";
import { FindingFormDialog } from "#client/dialogs/finding-dialogs.tsx";
import {
  findingsFigures,
  FindingsTableView,
  type FindingsFilterState,
} from "#client/findings-table.tsx";
import { loadedFromInfiniteOutcome } from "#client/format.ts";
import {
  SecurityProjectShell,
  SecurityShellOverlays,
} from "#client/layout.tsx";
import { useSecurityStream } from "#client/live.ts";
import { findingDetailPath } from "#client/paths.ts";
import { securityFindingsSearch } from "#client/search.ts";
import {
  LiveStatus,
  LoadMoreBar,
  SecurityLoadError,
  SecurityRefreshWarning,
  useActingActor,
  useProjectAuditContext,
} from "#client/ui.tsx";
import "./security.css";

function useFindingsFilter(): {
  readonly filter: FindingsFilterState;
  readonly patchFilter: (
    patch: Readonly<Record<string, string | undefined>>,
  ) => void;
} {
  const search = useRouteSearch(securityFindingsSearch);
  const updateSearch = useSearchUpdate();
  return {
    filter: {
      q: search.q ?? "",
      severity: search.severity ?? "",
      status: search.status ?? "",
      category: search.category ?? "",
      submodule: search.submodule ?? "",
      project: search.project ?? "",
      focusParam: search.focus,
    },
    patchFilter: (patch) => {
      updateSearch(patch, { replace: true });
    },
  };
}

function FindingsListSection({
  findings,
  loaded,
  figureLabel,
  sectionTitle,
  loadingText,
  filter,
  onPatchFilter,
  onRetry,
  hasNextPage,
  fetchingNextPage,
  onLoadMore,
  showProject,
  projects,
  submodules,
}: {
  readonly findings: Loaded<FindingSummary[]>;
  readonly loaded: readonly FindingSummary[] | null;
  readonly figureLabel: string;
  readonly sectionTitle: string;
  readonly loadingText: string;
  readonly filter: FindingsFilterState;
  readonly onPatchFilter: (
    patch: Readonly<Record<string, string | undefined>>,
  ) => void;
  readonly onRetry: () => void;
  readonly hasNextPage: boolean;
  readonly fetchingNextPage: boolean;
  readonly onLoadMore: () => void;
  readonly showProject?: boolean;
  readonly projects?: readonly ProjectSummary[];
  readonly submodules?: readonly SubmoduleSummary[];
}): React.JSX.Element {
  return (
    <>
      {loaded === null ? null : (
        <FigureStrip label={figureLabel} figures={findingsFigures(loaded)} />
      )}
      <Section title={sectionTitle} count={loaded?.length}>
        <LoadingBlock
          values={{ findings }}
          fallback={<State kind="loading">{loadingText}</State>}
          renderError={(errors) => (
            <SecurityLoadError
              message={`Findings unavailable: ${Loaded.messageOf(errors[0].error)}`}
              fetching={findings.fetching}
              retry={onRetry}
            />
          )}
        >
          {({ findings: rows }, meta) => (
            <>
              <SecurityRefreshWarning errors={meta.errors} />
              <FindingsTableView
                findings={rows}
                filter={filter}
                onPatchFilter={onPatchFilter}
                {...(showProject === undefined ? {} : { showProject })}
                {...(projects === undefined ? {} : { projects })}
                {...(submodules === undefined ? {} : { submodules })}
              />
              <LoadMoreBar
                hasNextPage={hasNextPage}
                fetching={fetchingNextPage}
                onLoadMore={onLoadMore}
                label="Load more findings"
              />
            </>
          )}
        </LoadingBlock>
      </Section>
    </>
  );
}

export function ProjectFindingsPage({
  projectSlug,
}: {
  readonly projectSlug: string;
}): React.JSX.Element {
  const navigate = useNavigate();
  const [logOpen, setLogOpen] = useState(false);
  const { filter, patchFilter } = useFindingsFilter();
  const { submodules, points, actor } = useProjectAuditContext(projectSlug);

  const query = useInfiniteQuery(
    findingsInfiniteQuery({ projectSlug, limit: 500 }),
  );
  const findings = loadedFromInfiniteOutcome(query);
  const loaded = Loaded.getOrElse(findings, null);

  return (
    <SecurityProjectShell
      projectSlug={projectSlug}
      tab="findings"
      actions={
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            setLogOpen(true);
          }}
        >
          <PlusIcon aria-hidden="true" />
          Log finding
        </Button>
      }
    >
      <title>{`Findings · ${projectSlug} · Security · Hub`}</title>
      <FindingsListSection
        findings={findings}
        loaded={loaded}
        figureLabel="Findings summary"
        sectionTitle="Findings"
        loadingText="Loading findings…"
        filter={filter}
        onPatchFilter={patchFilter}
        onRetry={() => {
          void query.refetch();
        }}
        hasNextPage={query.hasNextPage}
        fetchingNextPage={query.isFetchingNextPage}
        onLoadMore={() => {
          void query.fetchNextPage();
        }}
        submodules={submodules}
      />
      <FindingFormDialog
        open={logOpen}
        onOpenChange={setLogOpen}
        actor={actor}
        projectSlug={projectSlug}
        submodules={submodules}
        points={points}
        onSaved={(created) => {
          void navigate({
            href: findingDetailPath(created.projectSlug, created.identifier),
          });
        }}
      />
    </SecurityProjectShell>
  );
}

export function AllFindingsPage(): React.JSX.Element {
  const navigate = useNavigate();
  const [logOpen, setLogOpen] = useState(false);
  const { filter, patchFilter } = useFindingsFilter();
  const actor = useActingActor();

  const query = useInfiniteQuery(findingsInfiniteQuery({ limit: 500 }));
  const findings = loadedFromInfiniteOutcome(query);
  const projectsResult = useQuery(projectsQuery());
  const projects =
    Loaded.getOrElse(Loaded.fromQueryOutcome(projectsResult), null) ?? [];

  const loaded = Loaded.getOrElse(findings, null);
  const stream = useSecurityStream(null, loaded !== null);

  return (
    <SecurityShellOverlays>
      <main>
        <title>Security findings · Hub</title>
        <HeaderBar
          title="Security findings"
          titleId="main-heading"
          meta={loaded === null ? undefined : <LiveStatus snapshot={stream} />}
          actions={
            projects.length > 0 ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setLogOpen(true);
                }}
              >
                <PlusIcon aria-hidden="true" />
                Log finding
              </Button>
            ) : undefined
          }
        />
        <FindingsListSection
          findings={findings}
          loaded={loaded}
          figureLabel="All findings summary"
          sectionTitle="All findings"
          loadingText="Loading security findings…"
          filter={filter}
          onPatchFilter={patchFilter}
          onRetry={() => {
            void query.refetch();
          }}
          hasNextPage={query.hasNextPage}
          fetchingNextPage={query.isFetchingNextPage}
          onLoadMore={() => {
            void query.fetchNextPage();
          }}
          showProject
          projects={projects}
        />
        <FindingFormDialog
          open={logOpen}
          onOpenChange={setLogOpen}
          actor={actor}
          projects={projects}
          onSaved={(created) => {
            void navigate({
              href: findingDetailPath(created.projectSlug, created.identifier),
            });
          }}
        />
      </main>
    </SecurityShellOverlays>
  );
}
