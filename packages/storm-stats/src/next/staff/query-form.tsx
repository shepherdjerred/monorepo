import { useCallback } from "react";
import {
  ACTIVITY_GROUPS,
  PLATFORMS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  activityGroupLabel,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { DATE_FILTERS, TEXT_FILTERS, querySearch } from "./query-filters.ts";

/** Sets every field to what the address says. */
function fill(form: HTMLFormElement, search: string): void {
  const params = new URLSearchParams(search);
  const groups = new Set(params.get("activityGroups")?.split(","));
  const platform = params.get("platform") ?? "all";
  const bounced = ["true", "1"].includes(params.get("hasBounce") ?? "");
  for (const field of form.elements) {
    if (!(field instanceof HTMLInputElement)) continue;
    switch (field.name) {
      case "activityGroups":
        field.checked = groups.has(field.value);
        break;
      case "platform":
        field.checked = field.value === platform;
        break;
      case "hasBounce":
        field.checked = bounced;
        break;
      default:
        field.value = params.get(field.name) ?? "";
    }
  }
}

export function QueryForm({
  search,
  onRun,
}: {
  /** The filters in the address now. */
  readonly search: string;
  readonly onRun: (search: string) => void;
}) {
  const params = new URLSearchParams(search);
  const groups = new Set(params.get("activityGroups")?.split(","));
  const platform = params.get("platform") ?? "all";
  // The form stays mounted, so the focused button stays too. The fields follow
  // the address, which Back and Forward also change.
  // React calls this ref again only when it changes, so only for a new address.
  const follow = useCallback(
    (form: HTMLFormElement | null) => {
      if (form !== null) fill(form, search);
    },
    [search],
  );
  return (
    <search>
      <form
        ref={follow}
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
                inputMode={name.endsWith("Hours") ? "decimal" : undefined}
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
            onClick={(event) => {
              // The address may hold no filters to change: empty them here.
              const { form } = event.currentTarget;
              if (form !== null) fill(form, "");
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
