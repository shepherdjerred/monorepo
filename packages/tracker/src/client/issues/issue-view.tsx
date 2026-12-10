import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { useMemo } from "react";
import { Link, type AnyRouter } from "@tanstack/react-router";
import { LayoutGrid, List, Plus } from "lucide-react";
import type { BootstrapData } from "#client/data/api.ts";
import { Button, FilterBar, Select, State } from "@shepherdjerred/console-ui";
import { ErrorNotice } from "#client/ui/ui.tsx";
import {
  BoardSkeleton,
  ListSkeleton,
  ToolbarSkeleton,
} from "#client/ui/skeleton.tsx";
import { readDisplay } from "#client/views/display-options.ts";
import { IssueBulkBar } from "#client/controls/bulk-bar.tsx";
import { IssueContextMenu } from "#client/controls/issue-menu.tsx";
import { DisplayMenu } from "#client/views/display-menu.tsx";
import { activeFilterChips, IssueFilters } from "#client/views/filter-bar.tsx";
import { SortControl } from "#client/views/sort-control.tsx";
import { clearedFilters } from "#client/views/filters.ts";
import { IssueList } from "./issue-list.tsx";
import { useShell } from "#client/shell/shell-context.ts";
import { useRoute } from "#client/shell/route.ts";
import { rememberTeam } from "#client/shell/team.ts";
import { SaveView } from "#client/saved-views/save-view.tsx";
import { ViewIcon } from "#client/saved-views/view-icons.tsx";
import { hrefWith } from "#client/routes/search.ts";
import {
  useListSearch,
  useSearchText,
  useSearchWrite,
} from "#client/routes/navigation.tsx";

const Board = queryComponent(
  "tracker:board",
  async () => {
    const module = await import("#client/board/board.tsx");
    return { default: module.Board };
  },
  () => <BoardSkeleton />,
);

/**
 * The view's title and list/board switch. It needs no data, so the loading
 * skeleton shows the same heading in the same place.
 */
export function ViewHeading({
  views = [],
}: {
  /** The saved views, once the workspace has loaded, to name one opened. */
  views?: BootstrapData["views"];
}) {
  const search = useListSearch();
  const shared = { ...search, peek: undefined };
  const source = views.find((item) => item.id === search.saved);
  return (
    <div className="view-heading">
      <div>
        <h2 className="view-title">
          {source !== undefined && (
            <span className="heading-icon">
              <ViewIcon name={source.icon} size={16} />
            </span>
          )}
          {source?.name ??
            (search.mine === "true" ? "My issues" : "All issues")}
        </h2>
        <p className="view-tagline">Keep the next step in sight.</p>
      </div>
      <div className="view-toggle">
        <Link<AnyRouter, string, string>
          className="view-toggle-link"
          href={hrefWith("/issues", shared)}
          activeOptions={{ includeSearch: false }}
          onClick={() => {
            localStorage.setItem("tracker.view", "list");
          }}
          aria-label="List view"
        >
          <List size={16} />
        </Link>
        <Link<AnyRouter, string, string>
          className="view-toggle-link"
          href={hrefWith("/board", shared)}
          activeOptions={{ includeSearch: false }}
          onClick={() => {
            localStorage.setItem("tracker.view", "board");
          }}
          aria-label="Board view"
        >
          <LayoutGrid size={16} />
        </Link>
      </div>
    </div>
  );
}

function ResultsSkeleton({ board }: { board: boolean }) {
  const display = readDisplay(useListSearch());
  return board ? (
    <BoardSkeleton />
  ) : (
    <ListSkeleton
      grouped={display.groupBy !== "none"}
      hidden={display.hidden}
    />
  );
}

/** A list or board view while the workspace itself is still loading. */
export function ViewSkeleton({ board }: { board: boolean }) {
  return (
    <>
      <ViewHeading />
      <ToolbarSkeleton />
      <div className="issue-results">
        <div className="issue-results-body">
          <ResultsSkeleton board={board} />
        </div>
      </div>
    </>
  );
}

export function IssueView() {
  const { bootstrap, teamKey, view, list, create, selectionScope } = useShell();
  const slug = useRoute().projectSlug;
  const team = bootstrap.teams.find(({ key }) => key === teamKey);
  const loaded = useMemo(
    () => list.items.map(({ identifier }) => identifier),
    [list.items],
  );
  return (
    <>
      <ViewHeading views={bootstrap.views} />
      <Toolbar
        bootstrap={bootstrap}
        teamKey={teamKey}
        board={view === "board"}
        projectRoute={view === "project"}
        projectSlug={view === "project" ? slug : undefined}
      />
      {list.error !== null && <ErrorNotice error={list.error} />}
      <IssueContextMenu
        bootstrap={bootstrap}
        items={list.items}
        scope={selectionScope}
        className="issue-results"
      >
        <div
          className="issue-results-body"
          aria-busy={list.busy}
          data-placeholder={list.placeholder}
        >
          {list.loading ? (
            <ResultsSkeleton board={view === "board"} />
          ) : view === "board" ? (
            <Board
              items={list.items}
              states={bootstrap.states.filter(
                ({ teamId }) => teamId === team?.id,
              )}
            />
          ) : list.items.length === 0 ? (
            <State
              kind="empty"
              action={
                <Button
                  onClick={() => {
                    create();
                  }}
                  disabled={!bootstrap.writesEnabled}
                >
                  <Plus aria-hidden="true" />
                  Create issue
                </Button>
              }
            >
              No issues match this view. Create an issue or adjust your filters.
            </State>
          ) : (
            <IssueList />
          )}
        </div>
      </IssueContextMenu>
      {selectionScope !== "" && (
        <IssueBulkBar
          bootstrap={bootstrap}
          teamKey={teamKey}
          scope={selectionScope}
          loaded={loaded}
        />
      )}
    </>
  );
}

const issueNoun = { one: "issue", other: "issues" };

/**
 * The view toolbar on console-ui's `FilterBar`: search, the Filter control
 * and its chips, how many issues the view holds, "Clear filters", then
 * saving, sorting, the team and display options.
 */
function Toolbar({
  bootstrap,
  teamKey,
  board,
  projectRoute,
  projectSlug,
}: {
  bootstrap: BootstrapData;
  teamKey: string;
  board: boolean;
  projectRoute: boolean;
  projectSlug: string | undefined;
}) {
  const current = useListSearch();
  const write = useSearchWrite();
  const { list } = useShell();
  const search = useSearchText(current.q ?? "", (value) => {
    write({ q: value === "" ? undefined : value }, { replace: true });
  });
  const chips = activeFilterChips(current, bootstrap, projectRoute);
  return (
    <div className="view-toolbar">
      <FilterBar
        search={{
          id: "issue-search",
          label: "Search issues",
          placeholder: "Search…",
          value: search.text,
          onChange: search.change,
        }}
        filters={
          <IssueFilters
            bootstrap={bootstrap}
            teamKey={teamKey}
            projectRoute={projectRoute}
          />
        }
        // The server reports no total; "100+" says more pages exist.
        count={
          list.loading
            ? undefined
            : {
                shown: list.items.length,
                total: list.items.length,
                noun: issueNoun,
                more: list.hasMore,
              }
        }
        active={chips.length > 0 || search.text !== ""}
        onClear={() => {
          search.reset();
          write(clearedFilters(current, chips, projectRoute));
        }}
        end={
          <>
            <SaveView
              bootstrap={bootstrap}
              teamKey={teamKey}
              board={board}
              projectSlug={projectSlug}
            />
            <SortControl board={board} />
            <Select
              id="team-picker"
              label="Team"
              value={teamKey}
              options={bootstrap.teams.map((team) => ({
                value: team.key,
                label: team.name,
                icon: <span className="team-icon">{team.key}</span>,
              }))}
              onValueChange={(value) => {
                rememberTeam(value);
                write({
                  team: value,
                  // Statuses and labels belong to a team.
                  state: undefined,
                  label: undefined,
                  collapsed: undefined,
                  // A view belongs to the list it was opened as.
                  saved: undefined,
                });
              }}
            />
            <DisplayMenu board={board} />
          </>
        }
      />
    </div>
  );
}
