import { useCallback, useMemo, useRef, useState } from "react";
import { listSearch } from "#client/routes/search.ts";
import {
  useHistoryKey,
  useListSearch,
  usePageLocation,
  useSearchWrite,
} from "#client/routes/navigation.tsx";
import {
  defaultRangeExtractor,
  useWindowVirtualizer,
} from "@tanstack/react-virtual";
import { Button } from "@shepherdjerred/console-ui";
import { listRestore } from "#client/data/list-restore.ts";
import { localToday } from "#client/due/dates.ts";
import {
  effortOptions,
  kindOptions,
  priorityOptions,
  stateOptions,
  teamStates,
} from "#client/controls/property-options.tsx";
import {
  extendSelection,
  selectionStore,
  toggleSelected,
  useSelection,
  type Selection,
} from "#client/controls/selection.ts";
import { useShell } from "#client/shell/shell-context.ts";
import { registerReveal } from "#client/shell/list-navigation.ts";
import { useFreshRows } from "#client/live/remote-activity.ts";
import { readDisplay, toggleCollapsed } from "#client/views/display-options.ts";
import {
  buildRows,
  type GroupHeader,
  type ListRow,
} from "#client/views/grouping.ts";
import { GroupHeading, IssueRowItem, type RowOptions } from "./issue-row.tsx";
import { useIssuesDispatch } from "#client/dispatch/api.ts";
import { holdAnchor, visibleAnchor } from "./issue-list-anchor.ts";
import { feedback } from "#client/feedback/index.ts";

/**
 * Initial estimates match list.css, including the separator. Under 640px
 * the title stacks beneath the identifier and can wrap to multiple lines.
 */
const narrowList = 640;
const rowHeights = {
  wide: { issue: 48, group: 40 },
  narrow: { issue: 56, group: 40 },
} as const;
/** Before the list is measured, the viewport stands in for its width. */
const firstGuessNarrow = () =>
  globalThis.matchMedia(`(width < ${String(narrowList)}px)`).matches;
/** A grouped list loads this many pages at once so groups fill in early. */
const eagerPages = 10;

/** What follows the rows: the next page arriving, failing, or being asked for. */
function MoreRows({ eager }: { eager: boolean }) {
  const { list } = useShell();
  const loadMore = useRef(list.loadMore);
  loadMore.current = list.loadMore;
  // Each of these mounts once per loaded page, so each asks for one page.
  const whenNear = useCallback((element: HTMLDivElement | null) => {
    if (element === null) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore.current();
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  const atOnce = useCallback((element: HTMLDivElement | null) => {
    if (element !== null) {
      loadMore.current();
    }
  }, []);
  if (list.moreError !== null) {
    return (
      <div className="list-more" role="alert">
        <span>Could not load more issues.</span>
        <Button onClick={list.loadMore}>Retry</Button>
      </div>
    );
  }
  if (list.loadingMore) {
    return (
      // The list is `aria-busy` meanwhile; no live region announces it.
      <div className="list-more">Loading more issues…</div>
    );
  }
  if (!list.hasMore) {
    return null;
  }
  return (
    <div
      key={list.pageCount}
      className="list-sentinel"
      ref={eager ? atOnce : whenNear}
    />
  );
}

const rowKey = (row: ListRow) =>
  row.kind === "group" ? `group:${row.key}` : row.issue.id;
const useRowAssignments = (ids: readonly string[]) => useIssuesDispatch(ids);

/** The header of the group the top of the window is in, once it scrolled off. */
function stickyHeader(
  rows: readonly ListRow[],
  firstVisible: number,
): GroupHeader | undefined {
  for (let index = firstVisible; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "group") {
      return index === firstVisible ? undefined : row;
    }
  }
  return undefined;
}

function VirtualListRow({
  row,
  index,
  start,
  margin,
  measureElement,
  options,
  setSize,
  current,
  tabStop,
  selection,
  fresh,
  order,
  toggleGroup,
  createIn,
  setCurrent,
  openPeek,
  updateSelection,
}: {
  row: ListRow;
  index: number;
  start: number;
  margin: number;
  measureElement: (node: HTMLLIElement | null) => void;
  options: RowOptions;
  setSize: number;
  current: string | undefined;
  tabStop: number;
  selection: Selection;
  fresh: ReturnType<typeof useFreshRows>;
  order: readonly string[];
  toggleGroup: (key: string) => void;
  createIn: (header: GroupHeader) => (() => void) | undefined;
  setCurrent: (identifier: string) => void;
  openPeek: (identifier: string) => void;
  updateSelection: (change: (value: Selection) => Selection) => void;
}) {
  const style = { transform: `translateY(${String(start - margin)}px)` };
  if (row.kind === "group") {
    return (
      <li
        className="group-row"
        ref={measureElement}
        data-index={index}
        style={style}
      >
        <GroupHeading
          header={row}
          toggle={() => {
            toggleGroup(row.key);
          }}
          create={createIn(row)}
        />
      </li>
    );
  }
  const { identifier } = row.issue;
  return (
    <IssueRowItem
      issue={row.issue}
      position={row.position}
      setSize={setSize}
      placement={{ index, measure: measureElement, style }}
      options={options}
      state={{
        current: current === identifier,
        tabbable: tabStop === index,
        selected: selection.ids.has(identifier),
        fresh: fresh.has(identifier),
      }}
      actions={{
        focus: () => {
          setCurrent(identifier);
        },
        open: () => {
          openPeek(identifier);
        },
        toggle: () => {
          feedback("select");
          updateSelection((value) => toggleSelected(value, identifier));
        },
        extend: () => {
          feedback("select");
          updateSelection((value) =>
            extendSelection(value, order, current ?? identifier, identifier),
          );
          setCurrent(identifier);
        },
      }}
    />
  );
}

/**
 * The issue list, windowed: only the rows near the viewport are in the
 * document, so its cost does not grow with the team's backlog. Group
 * headers are rows of the window too; issue rows count their position among
 * the issues a reader can reach, so collapsed groups are not counted.
 */
export function IssueList() {
  const shell = useShell();
  const { list, current, setCurrent, openPeek, bootstrap } = shell;
  const historyKey = useHistoryKey();
  const page = usePageLocation();
  const url = page.pathname + page.searchStr;
  const search = useListSearch();
  const write = useSearchWrite();
  const display = readDisplay(search);
  const team = bootstrap.teams.find(({ key }) => key === shell.teamKey);
  const allStates = useMemo(
    () => (team === undefined ? [] : teamStates(bootstrap, team.id)),
    [bootstrap, team],
  );
  // A status filter limits the status groups to the statuses it keeps.
  const stateFilter = (search.state ?? []).join("\n");
  const states = useMemo(() => {
    const kept = stateFilter === "" ? [] : stateFilter.split("\n");
    return kept.length === 0
      ? allStates
      : allStates.filter(({ name }) => kept.includes(name));
  }, [allStates, stateFilter]);
  const today = localToday();
  const { rows, issues } = useMemo(
    () =>
      buildRows(list.items, {
        groupBy: display.groupBy,
        collapsed: display.collapsed,
        states,
        today,
      }),
    [list.items, display.groupBy, display.collapsed, states, today],
  );
  const order = useMemo(
    () => issues.map(({ identifier }) => identifier),
    [issues],
  );
  const selection = useSelection(shell.selectionScope);
  const selecting = selection.ids.size > 0;
  const options: RowOptions = {
    states: useMemo(() => stateOptions(allStates), [allStates]),
    priorities: priorityOptions,
    kinds: kindOptions,
    efforts: effortOptions,
    hidden: display.hidden,
    assignments: useRowAssignments(order),
  };
  const fresh = useFreshRows();
  // One row is in the tab order; J/K and the arrow keys move between rows.
  const currentIndex = rows.findIndex(
    (row) => row.kind === "issue" && row.issue.identifier === current,
  );
  const tabStop = Math.max(
    0,
    currentIndex === -1
      ? rows.findIndex((row) => row.kind === "issue")
      : currentIndex,
  );
  const [restore] = useState(() => listRestore.read(historyKey, url));
  const [margin, setMargin] = useState(0);
  const [narrow, setNarrow] = useState(firstGuessNarrow);
  const heights = narrow ? rowHeights.narrow : rowHeights.wide;
  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize: (index) =>
      rows[index]?.kind === "group" ? heights.group : heights.issue,
    // Rows are measured by position, as the restored sizes are saved.
    overscan: 8,
    scrollMargin: margin,
    // The router restores scroll once, before these rows exist and against
    // a page too short to scroll. The virtualizer scrolls to its initial
    // offset as it mounts, by when the rows' height is reserved.
    initialOffset: () => restore?.offset ?? globalThis.scrollY,
    initialMeasurementsCache: (restore?.sizes ?? []).map((size, index) => ({
      index,
      key: index,
      start: 0,
      end: size,
      size,
      lane: 0,
    })),
    // The focused row stays mounted while it is scrolled away, so focus and
    // the tab stop are never lost to the window.
    rangeExtractor: (range) =>
      [...new Set([...defaultRangeExtractor(range), tabStop])]
        .filter((index) => index < rows.length)
        .sort((a, b) => a - b),
  });
  // Until the pages a reload dropped are back, keep the list as tall as it
  // was, so the saved scroll position is somewhere the page can scroll to.
  const restoring =
    restore?.url === url && list.hasMore && list.pageCount < restore.pages;
  const resumed = useRef(false);
  const latest = useRef({ rows, order, virtualizer, restoring, list });
  latest.current = { rows, order, virtualizer, restoring, list };
  const attach = useCallback(
    (element: HTMLUListElement | null) => {
      if (element === null) {
        return;
      }
      const measure = () => {
        const box = element.getBoundingClientRect();
        setMargin(Math.round(box.top + globalThis.scrollY));
        setNarrow(box.width < narrowList);
      };
      const resized = new ResizeObserver(measure);
      resized.observe(document.body);
      // A restore is used once: coming back to this entry later, say after
      // closing a peek, must not drag the list to where it was restored to.
      if (restore?.url !== url) {
        resumed.current = true;
      }
      const resume = resumed.current ? undefined : restore;
      // The virtualizer is about to scroll to a restored offset.
      let offset = resume?.offset ?? globalThis.scrollY;
      const scrolled = () => {
        offset = globalThis.scrollY;
      };
      globalThis.addEventListener("scroll", scrolled, { passive: true });
      // That offset is a first guess; the anchor row then settles it exactly.
      let settling = resume?.anchor !== undefined;
      const release =
        resume?.anchor === undefined
          ? undefined
          : holdAnchor(element, resume.anchor, {
              reveal: () => {
                const state = latest.current;
                // Only issue rows anchor; group headings are never looked up.
                const index = state.rows.findIndex(
                  (row) =>
                    row.kind === "issue" &&
                    row.issue.identifier === resume.anchor?.identifier,
                );
                if (index !== -1) {
                  state.virtualizer.scrollToIndex(index, { align: "start" });
                }
              },
              waiting: () => latest.current.restoring,
              done: () => {
                settling = false;
                resumed.current = true;
              },
            });
      const save = () => {
        const state = latest.current;
        // Leaving in the middle of a restore keeps what is being restored,
        // not the part of it that has arrived so far.
        listRestore.save(
          historyKey,
          resume !== undefined && (settling || state.restoring)
            ? resume
            : {
                url,
                offset,
                anchor: visibleAnchor(element),
                pages: state.list.pageCount,
                size: state.virtualizer.getTotalSize(),
                sizes: state.virtualizer.measurementsCache.map(
                  ({ size }) => size,
                ),
              },
        );
      };
      globalThis.addEventListener("pagehide", save);
      const forget = registerReveal(
        (identifier) => {
          const state = latest.current;
          const index = state.rows.findIndex(
            (row) =>
              row.kind === "issue" && row.issue.identifier === identifier,
          );
          if (index === -1) {
            return false;
          }
          state.virtualizer.scrollToIndex(index, { align: "auto" });
          return true;
        },
        () => latest.current.order,
      );
      return () => {
        save();
        release?.();
        forget();
        globalThis.removeEventListener("pagehide", save);
        globalThis.removeEventListener("scroll", scrolled);
        resized.disconnect();
      };
    },
    [historyKey, url, restore],
  );
  const reserved = restoring ? restore.size : 0;
  const height = Math.max(virtualizer.getTotalSize(), reserved);
  const virtualRows = virtualizer.getVirtualItems();
  const offset = (virtualizer.scrollOffset ?? 0) - margin;
  const firstVisible =
    virtualRows.find((item) => item.end > offset)?.index ?? 0;
  const sticky = offset > 0 ? stickyHeader(rows, firstVisible) : undefined;
  const setSize = list.hasMore ? -1 : issues.length;
  const toggleGroup = (key: string) => {
    write((now) => toggleCollapsed(listSearch(now), key), {
      replace: true,
    });
  };
  const createIn = (header: GroupHeader) =>
    display.groupBy === "status"
      ? () => {
          shell.create({ stateName: header.key });
        }
      : undefined;
  const update = (change: (value: Selection) => Selection) => {
    selectionStore.update(shell.selectionScope, change);
  };
  return (
    <div className="issue-list-frame" data-selecting={selecting}>
      {sticky !== undefined && (
        <div className="group-sticky" aria-hidden="true">
          <GroupHeading
            header={sticky}
            toggle={() => {
              toggleGroup(sticky.key);
            }}
            create={createIn(sticky)}
            focusable={false}
          />
        </div>
      )}
      <ul
        className="issue-list"
        data-hidden={[...display.hidden].join(" ")}
        aria-label="Issues"
        ref={attach}
        style={{ height }}
      >
        {virtualRows.map((item) => {
          const row = rows[item.index];
          if (row === undefined) {
            return null;
          }
          return (
            <VirtualListRow
              key={rowKey(row)}
              row={row}
              index={item.index}
              start={item.start}
              margin={margin}
              measureElement={virtualizer.measureElement}
              options={options}
              setSize={setSize}
              current={current}
              tabStop={tabStop}
              selection={selection}
              fresh={fresh}
              order={order}
              toggleGroup={toggleGroup}
              createIn={createIn}
              setCurrent={setCurrent}
              openPeek={openPeek}
              updateSelection={update}
            />
          );
        })}
      </ul>
      <MoreRows
        eager={
          restoring ||
          (display.groupBy !== "none" && list.pageCount < eagerPages)
        }
      />
    </div>
  );
}
