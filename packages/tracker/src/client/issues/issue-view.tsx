import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { useCallback, useMemo, useRef, useState } from "react";
import { NavLink, useParams, useSearchParams } from "react-router";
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
import {
  activeFilterChips,
  IssueFilters,
  withoutFilters,
} from "#client/views/filter-bar.tsx";
import { SortControl } from "#client/views/sort-control.tsx";
import { IssueList } from "./issue-list.tsx";
import { useShell } from "#client/shell/shell-context.ts";
import { rememberTeam } from "#client/shell/team.ts";
import { SaveView } from "#client/saved-views/save-view.tsx";
import { ViewIcon } from "#client/saved-views/view-icons.tsx";
import { savedViewParam } from "#client/saved-views/view-params.ts";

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
  const [params] = useSearchParams();

  const shared = new URLSearchParams(params);
  shared.delete("peek");
  const source = views.find((item) => item.id === params.get(savedViewParam));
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
            (params.get("mine") === "true" ? "My issues" : "All issues")}
        </h2>
        <p className="view-tagline">Keep the next step in sight.</p>
      </div>
      <div className="view-toggle">
        <NavLink
          className="view-toggle-link"
          to={`/issues?${shared.toString()}`}
          onClick={() => {
            localStorage.setItem("tracker.view", "list");
          }}
          aria-label="List view"
        >
          <List size={16} />
        </NavLink>
        <NavLink
          className="view-toggle-link"
          to={`/board?${shared.toString()}`}
          onClick={() => {
            localStorage.setItem("tracker.view", "board");
          }}
          aria-label="Board view"
        >
          <LayoutGrid size={16} />
        </NavLink>
      </div>
    </div>
  );
}

function ResultsSkeleton({ board }: { board: boolean }) {
  const [params] = useSearchParams();
  const display = readDisplay(params);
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
  const { slug } = useParams();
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

/**
 * The search box's text, written to `q` after a pause without adding a
 * history entry per keystroke. Back, Forward and "Clear filters" change
 * the URL underneath it.
 */
function useSearchText() {
  const [params, setParams] = useSearchParams();
  const applied = params.get("q") ?? "";
  const [text, setText] = useState(applied);
  const [seen, setSeen] = useState(applied);
  const [written, setWritten] = useState(applied);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  if (applied !== seen) {
    setSeen(applied);
    if (applied !== written) {
      setText(applied);
    }
  }
  const cancelOnUnmount = useCallback(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const change = (value: string) => {
    setText(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const next = new URLSearchParams(globalThis.location.search);
      if (value === "") {
        next.delete("q");
      } else {
        next.set("q", value);
      }
      setWritten(value);
      setParams(next, { replace: true, preventScrollReset: true });
    }, 200);
  };
  /** Empties the box at once, for a change that clears `q` itself. */
  const reset = () => {
    clearTimeout(timer.current);
    setText("");
    setWritten("");
  };
  return { text, change, reset, cancelOnUnmount };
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
  const [params, setParams] = useSearchParams();
  const { list } = useShell();
  const search = useSearchText();
  const chips = activeFilterChips(params, bootstrap, projectRoute);
  return (
    <div className="view-toolbar" ref={search.cancelOnUnmount}>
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
          const next = withoutFilters(params, chips);
          next.delete("q");
          search.reset();
          setParams(next, { preventScrollReset: true });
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
                const next = new URLSearchParams(params);
                next.set("team", value);
                // Statuses and labels belong to a team.
                next.delete("state");
                next.delete("label");
                next.delete("collapsed");
                // A view belongs to the list it was opened as.
                next.delete(savedViewParam);
                rememberTeam(value);
                setParams(next, { preventScrollReset: true });
              }}
            />
            <DisplayMenu board={board} />
          </>
        }
      />
    </div>
  );
}
