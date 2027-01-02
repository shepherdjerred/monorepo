import {
  ACTIVITY_GROUPS,
  PLATFORMS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  activityGroupLabel,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { DATE_FILTERS, TEXT_FILTERS, querySearch } from "./query-filters.ts";

export function QueryForm({
  search,
  onRun,
}: {
  /** The filters in the address now. */
  readonly search: string;
  readonly onRun: (search: string) => void;
}) {
  const params = new URLSearchParams(search);
  const groups = new Set(
    params
      .getAll("activityGroups")
      // The server reads the address with each name trimmed, so the boxes do too.
      .flatMap((value) => value.split(",").map((group) => group.trim())),
  );
  const platform = params.get("platform") ?? "all";
  return (
    <search>
      <form
        action="/staff/query"
        className="staffQuery"
        onSubmit={(event) => {
          event.preventDefault();
          onRun(querySearch(new FormData(event.currentTarget)));
        }}
      >
        <div className="staffFields">
          {DATE_FILTERS.map(({ name, label }) => (
            <label key={name} className="staffField">
              {label}
              <input
                type="date"
                name={name}
                defaultValue={params.get(name) ?? ""}
              />
            </label>
          ))}
          {TEXT_FILTERS.map(({ name, label }) => (
            <label key={name} className="staffField">
              {label}
              <input
                type="text"
                name={name}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                defaultValue={params.get(name) ?? ""}
              />
            </label>
          ))}
        </div>
        <fieldset>
          <legend>How active</legend>
          {ACTIVITY_GROUPS.map((group) => (
            <label key={group}>
              <input
                type="checkbox"
                name="activityGroups"
                value={group}
                defaultChecked={groups.has(group)}
              />{" "}
              {activityGroupLabel(group)}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Platform</legend>
          {["all", ...PLATFORMS].map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="platform"
                value={value}
                defaultChecked={platform === value}
              />{" "}
              {value === "all"
                ? "All platforms"
                : formatPlatform(value === "java" ? "java" : "bedrock")}
            </label>
          ))}
        </fieldset>
        <label>
          <input
            type="checkbox"
            name="hasBounce"
            value="true"
            defaultChecked={
              params.get("hasBounce") === "true" ||
              params.get("hasBounce") === "1"
            }
          />{" "}
          Only players refused or kicked at least once
        </label>
        <div className="serverActions">
          <button type="submit" className="statsButton">
            Run query
          </button>
          <button
            type="button"
            className="statsButton"
            onClick={() => {
              onRun("");
            }}
          >
            Clear filters
          </button>
        </div>
      </form>
    </search>
  );
}
