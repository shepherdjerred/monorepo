import { useSearchParams } from "react-router";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  SlidersHorizontal,
} from "lucide-react";
import { Popover, Select } from "@shepherdjerred/console-ui";
import {
  boardSortOptions,
  groupOptions,
  searchSortOptions,
  sortDirectionSummary,
  sortOptions,
} from "#client/controls/property-options.tsx";
import {
  BoardSortSchema,
  GroupBySchema,
  hasSearchQuery,
  oppositeSortDirection,
  readDisplay,
  rowProperties,
  SortSchema,
  writeDisplay,
  type DisplayChanges,
  type RowProperty,
} from "./display-options.ts";

const propertyNames: Record<RowProperty, string> = {
  labels: "Labels",
  effort: "Effort",
  project: "Project",
  date: "Updated",
  due: "Due date",
  assignee: "Assignee",
};

/**
 * Grouping, ordering and which properties rows or cards show. Every choice is
 * in the address, so the view can be shared.
 */
export function DisplayMenu({ board }: { board: boolean }) {
  const [params, setParams] = useSearchParams();
  const display = readDisplay(params);
  const searching = !board && hasSearchQuery(params);
  const activeSort = board ? display.boardSort : display.sort;
  const activeDir = board ? display.boardSortDir : display.sortDir;
  const selectedSort =
    searching && !display.hasExplicitSort ? "relevance" : activeSort;
  const write = (change: DisplayChanges) => {
    setParams(writeDisplay(params, change), { preventScrollReset: true });
  };
  return (
    <Popover
      title="Display"
      align="end"
      trigger={
        <button type="button" id="display-button" className="toolbar-button">
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span>Display</span>
        </button>
      }
    >
      {!board && (
        <label className="display-row">
          <span>Grouping</span>
          <span className="display-field">
            <Select
              id="display-group"
              label="Grouping"
              fill
              value={display.groupBy}
              options={groupOptions}
              onValueChange={(value) => {
                write({ groupBy: GroupBySchema.parse(value) });
              }}
            />
          </span>
        </label>
      )}
      <div className="display-row">
        <span>Ordering</span>
        <div className="display-order-controls">
          <Select
            id="display-sort"
            label="Ordering"
            fill
            value={selectedSort}
            options={
              board
                ? boardSortOptions
                : searching
                  ? searchSortOptions
                  : sortOptions
            }
            onValueChange={(value) => {
              if (board) {
                write({ boardSort: BoardSortSchema.parse(value) });
              } else if (value === "relevance") {
                write({ clearSort: true });
              } else {
                write({ sort: SortSchema.parse(value) });
              }
            }}
          />
          {selectedSort !== "board" && selectedSort !== "relevance" && (
            <button
              type="button"
              id="display-sort-direction"
              className="toolbar-button sort-dir-button"
              aria-label={`Ordering direction: ${sortDirectionSummary(activeSort, activeDir)}`}
              onClick={() => {
                const nextDir = oppositeSortDirection(activeDir);
                write(
                  board
                    ? { boardSort: activeSort, sortDir: nextDir }
                    : { sort: display.sort, sortDir: nextDir },
                );
              }}
            >
              {activeDir === "desc" ? (
                <ArrowDownWideNarrow size={14} aria-hidden="true" />
              ) : (
                <ArrowUpNarrowWide size={14} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>
      <label className="display-row display-switch">
        <span>Show sub-issues</span>
        <input
          type="checkbox"
          role="switch"
          id="display-subissues"
          checked={display.showSubIssues}
          onChange={(event) => {
            write({ showSubIssues: event.target.checked });
          }}
        />
      </label>
      <fieldset className="display-properties">
        <legend>Show on {board ? "cards" : "rows"}</legend>
        <div>
          {rowProperties.map((property) => {
            const shown = !display.hidden.has(property);
            return (
              <button
                type="button"
                key={property}
                className="toggle-chip"
                aria-pressed={shown}
                onClick={() => {
                  const hidden = new Set(display.hidden);
                  if (shown) {
                    hidden.add(property);
                  } else {
                    hidden.delete(property);
                  }
                  write({ hidden });
                }}
              >
                {propertyNames[property]}
              </button>
            );
          })}
        </div>
      </fieldset>
    </Popover>
  );
}
