/** The dates, platform and player group that the trends share. */
import { useState, type ReactNode } from "react";
import { Select } from "@shepherdjerred/storm-theme/react";
import {
  ACTIVITY_GROUPS,
  PLATFORMS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ExploreQuerySchema } from "@shepherdjerred/storm-stats/shared/explore.ts";
import { formatPlatform } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress } from "./address.ts";
import { GROUP_LABELS } from "./labels.ts";

type Range = "7full" | "30d" | "90d" | "today" | "yesterday" | "custom";

const RANGE_OPTIONS = [
  { value: "7full", label: "Last 7 full days" },
  { value: "30d", label: "Last 30 full days" },
  { value: "90d", label: "Last 90 full days" },
  { value: "today", label: "Today so far" },
  { value: "yesterday", label: "Yesterday" },
  { value: "custom", label: "Custom dates" },
] as const;

/** A selection that only makes sense for the dates it was made in. */
export const CLEARED = {
  day: undefined,
  cohort: undefined,
  horizon: undefined,
  result: undefined,
} as const;

function currentRange(params: URLSearchParams): Range {
  if (params.has("from")) return "custom";
  const range = params.get("range");
  // Old links' "7d" means the last seven full days now.
  return RANGE_OPTIONS.find(({ value }) => value === range)?.value ?? "7full";
}

function CustomDates({ since }: { readonly since: string | undefined }) {
  const { params, set } = useServerAddress();
  const [error, setError] = useState("");
  return (
    <form
      className="serverDates"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const parsed = ExploreQuerySchema.safeParse({
          from: form.get("from"),
          to: form.get("to"),
        });
        if (!parsed.success) {
          setError("Choose up to 90 days, first day first.");
          return;
        }
        setError("");
        set({
          ...CLEARED,
          range: undefined,
          from: parsed.data.from,
          to: parsed.data.to,
        });
      }}
    >
      {(["from", "to"] as const).map((name) => (
        <label key={`${name}-${params.get(name) ?? ""}`}>
          {name === "from" ? "From" : "Through"}
          <input
            type="date"
            name={name}
            min={since}
            required
            defaultValue={params.get(name) ?? ""}
          />
        </label>
      ))}
      <button type="submit" className="statsButton">
        Show these dates
      </button>
      {error === "" ? null : <span role="alert">{error}</span>}
    </form>
  );
}

export function Filters({
  since,
  players = true,
  children,
}: {
  /** The first day with records, once known. */
  readonly since: string | undefined;
  /** Whether platform and player group apply. */
  readonly players?: boolean;
  /** Choices before the dates. */
  readonly children?: ReactNode;
}) {
  const { params, set } = useServerAddress();
  const chosen = currentRange(params);
  const [custom, setCustom] = useState(false);
  const range = custom ? "custom" : chosen;
  return (
    <>
      <div className="serverFilters">
        {children}
        <Select
          label="Dates"
          value={range}
          options={RANGE_OPTIONS}
          onChange={(next) => {
            setCustom(next === "custom");
            if (next !== "custom")
              set({
                ...CLEARED,
                range: next === "7full" ? undefined : next,
                from: undefined,
                to: undefined,
              });
          }}
        />
        {players ? (
          <>
            <Select
              label="Platform"
              value={
                PLATFORMS.find((id) => id === params.get("platform")) ?? "all"
              }
              options={[
                { value: "all", label: "All platforms" },
                ...PLATFORMS.map((id) => ({
                  value: id,
                  label: formatPlatform(id),
                })),
              ]}
              onChange={(next) => {
                set({ platform: next === "all" ? undefined : next });
              }}
            />
            <Select
              label="Players"
              value={
                ACTIVITY_GROUPS.find((id) => id === params.get("group")) ??
                "all"
              }
              options={[
                { value: "all", label: "All groups" },
                ...ACTIVITY_GROUPS.map((id) => ({
                  value: id,
                  label: GROUP_LABELS[id],
                })),
              ]}
              onChange={(next) => {
                set({ group: next === "all" ? undefined : next });
              }}
            />
          </>
        ) : null}
      </div>
      {range === "custom" ? <CustomDates since={since} /> : null}
    </>
  );
}
