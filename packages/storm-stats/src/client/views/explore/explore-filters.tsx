import { useState } from "react";
import { activityGroupLabel } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import { ACTIVITY_GROUPS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ExploreQuerySchema } from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  clearSelection,
  type ExploreProps,
  milestones,
  ShareView,
} from "./explore-tools.tsx";
function Dates({ data, update }: ExploreProps) {
  const [error, setError] = useState("");
  return (
    <form
      className="explore-row"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const from = form.get("from"),
          to = form.get("to");
        const check = ExploreQuerySchema.safeParse({ from, to });
        if (
          typeof from !== "string" ||
          typeof to !== "string" ||
          !check.success
        ) {
          setError("Choose a range of 1–90 days in order.");
          return;
        }
        setError("");
        update({ from, to, range: undefined, ...clearSelection });
      }}
    >
      <label>
        From
        <input
          type="date"
          name="from"
          required
          defaultValue={data.current.from}
          max={data.today}
        />
      </label>
      <label>
        Through
        <input
          type="date"
          name="to"
          required
          defaultValue={data.current.to}
          max={data.today}
        />
      </label>
      <button type="submit" className="btn">
        Apply dates
      </button>
      {error && <span role="alert">{error}</span>}
    </form>
  );
}

export function Filters(props: ExploreProps & { search: string }) {
  const { data, filters, update, search } = props;
  const preset = filters.from === undefined ? (filters.range ?? "7d") : "";
  const personalFilters =
    filters.section === "activity" || filters.section === "retention";
  return (
    <section aria-label="Filters" className="panel">
      <div className="explore-row">
        {(["activity", "retention", "community", "acquisition"] as const).map(
          (section) => (
            <button
              key={section}
              type="button"
              className="btn"
              aria-pressed={filters.section === section}
              onClick={() => {
                update({
                  section,
                  ...clearSelection,
                  ...(section === "community" || section === "acquisition"
                    ? {
                        group: undefined,
                        platform: undefined,
                        milestone: undefined,
                        outcome: undefined,
                      }
                    : {}),
                });
              }}
            >
              {section.charAt(0).toUpperCase() + section.slice(1)}
            </button>
          ),
        )}
      </div>
      <div className="explore-controls">
        <div className="explore-row">
          <label>
            Period
            <select
              value={preset}
              onChange={(event) => {
                update({
                  range: event.target.value,
                  from: undefined,
                  to: undefined,
                  ...clearSelection,
                });
              }}
            >
              {preset === "" && <option value="">Custom</option>}
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="7full">Last 7 full days</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="90d">Last 90 days</option>
            </select>
          </label>
          {personalFilters && (
            <>
              <label>
                Platform
                <select
                  value={filters.platform ?? ""}
                  onChange={(event) => {
                    update({ platform: event.target.value });
                  }}
                >
                  <option value="">All platforms</option>
                  <option value="java">Java</option>
                  <option value="bedrock">Bedrock</option>
                </select>
              </label>
              <label>
                Current activity
                <select
                  value={filters.group ?? ""}
                  onChange={(event) => {
                    update({ group: event.target.value });
                  }}
                >
                  <option value="">All groups</option>
                  {ACTIVITY_GROUPS.map((group) => (
                    <option key={group} value={group}>
                      {activityGroupLabel(group)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <ShareView key={search} search={search} data={data} />
          <SpaLink href="/explore">Reset</SpaLink>
        </div>
        <Dates key={data.current.from + data.current.to} {...props} />
      </div>
      {filters.milestone && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            update({ milestone: undefined, outcome: undefined });
          }}
        >
          {milestones[filters.milestone]} · {filters.outcome} ×
        </button>
      )}
      <p className="explore-note">
        Pacific dates ·{" "}
        {data.trackedFrom !== null && data.observedThrough !== null
          ? "Session records from " +
            data.trackedFrom +
            " through " +
            data.observedThrough
          : "No session coverage yet"}
        . Partial periods include today or have gaps.
      </p>
    </section>
  );
}
