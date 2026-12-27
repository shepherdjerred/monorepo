import {
  Banner,
  Button,
  ButtonLink,
  Chip,
  CopyButton,
  DataTable,
  FilterBar,
  HeaderBar,
  Select,
  Tabs,
  type PickerOptions,
  type TabOption,
} from "@shepherdjerred/console-ui";
import { RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import {
  IssueSortSchema,
  type IssueFilterTab,
  type IssueListItem,
  type IssueSort,
  type IssueState,
  type ProjectSummary,
} from "#shared/contract.ts";
import { issueTriage } from "./format.ts";
import { issueColumns } from "./issue-cell.tsx";
import { IssueRowMenu } from "./issue-row-menu.tsx";
import { errorsShortcuts } from "./shortcuts.ts";

function parseSortParam(raw: string | null): IssueSort {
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
          <ButtonLink render={<RouterLink href="/projects" />}>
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
  readonly onTriageIssues?: (
    issues: readonly IssueListItem[],
    state: IssueState,
  ) => void;
  readonly onOpenIssue?: (issue: IssueListItem) => void;
  readonly onLoadMore: () => void;
  readonly onRefresh: () => void;
};

const SORT_OPTIONS: PickerOptions = [
  { value: "last_seen", label: "Last seen" },
  { value: "events", label: "Most events" },
  { value: "first_seen", label: "First seen" },
];
const ISSUE_NOUN = { one: "issue", other: "issues" } as const;

function makeBulkActions(
  isMutating: boolean,
  onBulkState: (state: IssueState) => void,
): () => React.JSX.Element {
  return () => (
    <BulkActions isMutating={isMutating} onBulkState={onBulkState} />
  );
}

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

  const [currentRowKey, setCurrentRowKey] = useState<string | undefined>();

  const rowKeys = useMemo(() => items.map((item) => item.id), [items]);
  const byId = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );
  const activeCurrentRowKey =
    currentRowKey !== undefined && byId.has(currentRowKey)
      ? currentRowKey
      : undefined;

  const openIssue = (issue: IssueListItem): void => {
    if (props.onOpenIssue !== undefined) {
      props.onOpenIssue(issue);
    } else if ("location" in globalThis) {
      globalThis.location.assign(
        `/issues/${encodeURIComponent(issueTriage.ref(issue))}`,
      );
    }
  };
  const triage = (
    targets: readonly IssueListItem[],
    nextState: IssueState,
  ): void => {
    if (targets.length === 0) return;
    if (props.onTriageIssues === undefined) props.onBulkState(nextState);
    else props.onTriageIssues(targets, nextState);
  };

  const shortcutsRef = errorsShortcuts.useIssuesTriage({
    items,
    rowKeys,
    byId,
    selectedIds,
    activeCurrentRowKey,
    isMutating,
    setCurrentRowKey,
    onSelectionChange: props.onSelectionChange,
    onOpen: openIssue,
    onTriage: triage,
    nextResolve: issueTriage.nextResolveState,
    nextMute: issueTriage.nextMuteState,
  });

  const tabOptions = useMemo(
    () => buildTabOptions(projectSummary),
    [projectSummary],
  );
  const projectOptions: PickerOptions = useMemo(
    () => [
      { value: "", label: "All projects" },
      ...projects.map((p) => ({ value: p.slug, label: p.name })),
    ],
    [projects],
  );
  const columns = useMemo(
    () =>
      issueColumns({ projectInline: lockedProjectSlug === undefined, nowMs }),
    [lockedProjectSlug, nowMs],
  );

  return (
    <main id="main" ref={shortcutsRef}>
      <title>{`${title} · Errors`}</title>
      <HeaderBar
        titleId="main-heading"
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
          placeholder: "ID, type, message, fingerprint…",
          value: query,
          onChange: props.onQueryChange,
        }}
        filters={
          <>
            {lockedProjectSlug === undefined ? (
              <Select
                label="Project"
                value={projectFilter}
                onValueChange={props.onProjectFilterChange}
                options={projectOptions}
              />
            ) : null}
            <Select
              label="Sort"
              value={sort}
              onValueChange={(next) => {
                props.onSortChange(parseSortParam(next));
              }}
              options={SORT_OPTIONS}
            />
          </>
        }
        count={{ shown: items.length, total: items.length, noun: ISSUE_NOUN }}
      />
      <IssueRowMenu
        items={items}
        byId={byId}
        selectedIds={selectedIds}
        isMutating={isMutating}
        onFocusRow={setCurrentRowKey}
        onOpen={openIssue}
        onTriage={triage}
      >
        <DataTable
          caption="Issues"
          hideCaption
          rows={items}
          rowKey={(issue) => issue.id}
          rowLabel={(issue) => `${issue.type}: ${issue.value}`}
          columns={columns}
          emptyMessage="No issues match the current filters."
          selectable
          stack
          currentRowKey={activeCurrentRowKey}
          onCurrentRowChange={setCurrentRowKey}
          selectedKeys={[...selectedIds]}
          onSelectionChange={(keys) => {
            props.onSelectionChange(new Set(keys));
          }}
          bulkActions={makeBulkActions(isMutating, props.onBulkState)}
        />
      </IssueRowMenu>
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
