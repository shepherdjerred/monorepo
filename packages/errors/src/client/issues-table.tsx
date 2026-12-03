import {
  Banner,
  Button,
  ButtonLink,
  Chip,
  CopyButton,
  DataTable,
  Field,
  FilterBar,
  HeaderBar,
  Tabs,
  type TabOption,
} from "@shepherdjerred/console-ui";
import { RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import {
  IssueSortSchema,
  type IssueFilterTab,
  type IssueListItem,
  type IssueSort,
  type IssueState,
  type ProjectSummary,
} from "#shared/contract.ts";
import { issueColumns } from "./issue-cell.tsx";

export function parseSortParam(raw: string | null): IssueSort {
  const parsed = IssueSortSchema.safeParse(raw);
  return parsed.success ? parsed.data : "last_seen";
}

function buildTabOptions(
  project: ProjectSummary | undefined,
): readonly TabOption<IssueFilterTab>[] {
  return [
    {
      value: "unresolved",
      label: "Unresolved",
      ...(project === undefined ? {} : { count: project.unresolvedCount }),
    },
    {
      value: "regressed",
      label: "Regressed",
      ...(project !== undefined && project.regressedCount > 0
        ? { count: project.regressedCount }
        : {}),
    },
    {
      value: "muted",
      label: "Muted",
      ...(project !== undefined && project.mutedCount > 0
        ? { count: project.mutedCount }
        : {}),
    },
    { value: "resolved", label: "Resolved" },
    { value: "all", label: "All" },
  ];
}

function BulkActions({
  isMutating,
  onBulkState,
}: {
  readonly isMutating: boolean;
  readonly onBulkState: (state: IssueState) => void;
}): React.JSX.Element {
  return (
    <>
      <Button
        variant="primary"
        disabled={isMutating}
        onClick={() => {
          onBulkState("RESOLVED");
        }}
      >
        Resolve
      </Button>
      <Button
        disabled={isMutating}
        onClick={() => {
          onBulkState("RESOLVED_NEXT_RELEASE");
        }}
      >
        Next release
      </Button>
      <Button
        disabled={isMutating}
        onClick={() => {
          onBulkState("MUTED");
        }}
      >
        Mute
      </Button>
      <Button
        disabled={isMutating}
        onClick={() => {
          onBulkState("OPEN");
        }}
      >
        Reopen
      </Button>
    </>
  );
}

function IssuesHeaderActions({
  projectSummary,
  isRefreshing,
  onRefresh,
}: {
  readonly projectSummary: ProjectSummary | undefined;
  readonly isRefreshing: boolean;
  readonly onRefresh: () => void;
}): React.JSX.Element {
  return (
    <>
      {projectSummary === undefined ? null : (
        <>
          <Chip label="DSN" value={projectSummary.dsn} />
          <CopyButton
            text={projectSummary.dsn}
            label="Copy DSN"
            variant="text"
          />
          <ButtonLink render={<Link to="/projects" />}>
            <SettingsIcon aria-hidden="true" />
            Settings
          </ButtonLink>
        </>
      )}
      <Button disabled={isRefreshing} onClick={onRefresh}>
        <RefreshCwIcon aria-hidden="true" />
        Refresh
      </Button>
    </>
  );
}

export type IssuesInboxViewProps = {
  readonly title: string;
  readonly tab: IssueFilterTab;
  readonly query: string;
  readonly sort: IssueSort;
  readonly projectFilter: string;
  readonly lockedProjectSlug?: string | undefined;
  readonly projectSummary?: ProjectSummary | undefined;
  readonly projects: readonly ProjectSummary[];
  readonly items: readonly IssueListItem[];
  readonly selectedIds: ReadonlySet<string>;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage?: boolean;
  readonly isRefreshing?: boolean;
  readonly isMutating?: boolean;
  readonly mutationError?: string | null;
  readonly nowMs?: number | undefined;
  readonly onTabChange: (next: IssueFilterTab) => void;
  readonly onQueryChange: (next: string) => void;
  readonly onProjectFilterChange: (next: string) => void;
  readonly onSortChange: (next: IssueSort) => void;
  readonly onSelectionChange: (ids: ReadonlySet<string>) => void;
  readonly onBulkState: (state: IssueState) => void;
  readonly onLoadMore: () => void;
  readonly onRefresh: () => void;
};

const ISSUE_NOUN = { one: "issue", other: "issues" } as const;

export function IssuesInboxView(
  props: IssuesInboxViewProps,
): React.JSX.Element {
  const {
    title,
    tab,
    query,
    sort,
    projectFilter,
    lockedProjectSlug,
    projectSummary,
    projects,
    items,
    selectedIds,
    hasNextPage,
    isFetchingNextPage = false,
    isRefreshing = false,
    isMutating = false,
    mutationError = null,
    nowMs,
  } = props;

  const tabOptions = useMemo(
    () => buildTabOptions(projectSummary),
    [projectSummary],
  );
  const columns = useMemo(
    () =>
      issueColumns({ projectInline: lockedProjectSlug === undefined, nowMs }),
    [lockedProjectSlug, nowMs],
  );

  return (
    <main id="main">
      <title>{`${title} · Errors`}</title>
      <HeaderBar
        title={title}
        tabs={
          <Tabs
            label="Filter issues"
            options={tabOptions}
            value={tab}
            onChange={props.onTabChange}
          />
        }
        actions={
          <IssuesHeaderActions
            projectSummary={projectSummary}
            isRefreshing={isRefreshing}
            onRefresh={props.onRefresh}
          />
        }
      />

      {mutationError === null ? null : (
        <Banner severity="error" role="alert">
          {mutationError}
        </Banner>
      )}

      <FilterBar
        search={{
          label: "Search issues",
          placeholder: "Type, message, fingerprint…",
          value: query,
          onChange: props.onQueryChange,
        }}
        filters={
          <>
            {lockedProjectSlug === undefined ? (
              <Field label="Project" layout="inline">
                {(control) => (
                  <select
                    {...control}
                    value={projectFilter}
                    onChange={(event) => {
                      props.onProjectFilterChange(event.currentTarget.value);
                    }}
                  >
                    <option value="">All projects</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.slug}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            ) : null}
            <Field label="Sort" layout="inline">
              {(control) => (
                <select
                  {...control}
                  value={sort}
                  onChange={(event) => {
                    props.onSortChange(
                      parseSortParam(event.currentTarget.value),
                    );
                  }}
                >
                  <option value="last_seen">Last seen</option>
                  <option value="events">Most events</option>
                  <option value="first_seen">First seen</option>
                </select>
              )}
            </Field>
          </>
        }
        count={{
          shown: items.length,
          total: items.length,
          noun: ISSUE_NOUN,
        }}
      />

      <DataTable
        caption="Issues"
        hideCaption
        rows={items}
        rowKey={(issue) => issue.id}
        rowLabel={(issue) => `${issue.type}: ${issue.value}`}
        columns={columns}
        emptyMessage="No issues match the current filters."
        selectable
        selectedKeys={[...selectedIds]}
        onSelectionChange={(keys) => {
          props.onSelectionChange(new Set(keys));
        }}
        bulkActions={() => (
          <BulkActions
            isMutating={isMutating}
            onBulkState={props.onBulkState}
          />
        )}
      />

      {hasNextPage ? (
        <div className="ui-section-foot">
          <Button disabled={isFetchingNextPage} onClick={props.onLoadMore}>
            {isFetchingNextPage ? "Loading more…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </main>
  );
}
