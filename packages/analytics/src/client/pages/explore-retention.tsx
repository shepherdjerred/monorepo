import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Field,
  Section,
  Select,
  State,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { SiteFilterField } from "#client/components/filters.tsx";
import { RetentionMatrix } from "#client/components/visuals.tsx";
import {
  ExploreQueryError,
  ExploreStaleBanner,
  type ExplorePanelProps,
} from "#client/pages/explore-shared.tsx";
import { useTRPC } from "#client/trpc.ts";

const PERIOD_OPTIONS: readonly PickerOption[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
];

const PERIOD_COUNT_OPTIONS: readonly PickerOption[] = [
  { value: "4", label: "4 periods" },
  { value: "6", label: "6 periods" },
  { value: "8", label: "8 periods" },
  { value: "12", label: "12 periods" },
];

const TIMEZONE_OPTIONS: readonly PickerOption[] = [
  { value: "UTC", label: "UTC" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles" },
];

export function ExploreRetentionPanel({
  days,
  siteKey,
  eventOptions,
  siteOptions,
  onSiteChange,
}: ExplorePanelProps): React.JSX.Element {
  const trpc = useTRPC();
  const [cohortEvent, setCohortEvent] = useState<string>("$pageview");
  const [returnEvent, setReturnEvent] = useState<string>("__same__");
  const [period, setPeriod] = useState<"day" | "week">("week");
  const [periods, setPeriods] = useState<string>("6");
  const [timezone, setTimezone] = useState<string>("UTC");

  const returnOptions = useMemo<PickerOption[]>(
    () => [{ value: "__same__", label: "Any / same event" }, ...eventOptions],
    [eventOptions],
  );

  const query = useQuery(
    trpc.retention.queryOptions({
      days,
      siteKey,
      stage: "prod",
      cohortEvent,
      returnEvent: returnEvent === "__same__" ? null : returnEvent,
      period,
      periods: Number.parseInt(periods, 10),
      timezone,
      firstSeenOnly: false,
      excludeIncompleteFollowingPeriod: false,
      filters: [],
    }),
  );

  return (
    <>
      <div className="an-toolbar-grid">
        <Field label="Cohort event">
          {({ id }) => (
            <Select
              id={id}
              label="Cohort event"
              value={cohortEvent}
              options={eventOptions}
              onValueChange={setCohortEvent}
            />
          )}
        </Field>
        <Field label="Return event">
          {({ id }) => (
            <Select
              id={id}
              label="Return event"
              value={returnEvent}
              options={returnOptions}
              onValueChange={setReturnEvent}
            />
          )}
        </Field>
        <Field label="Interval">
          {({ id }) => (
            <Select
              id={id}
              label="Interval"
              value={period}
              options={PERIOD_OPTIONS}
              onValueChange={(next) => {
                setPeriod(next === "day" ? "day" : "week");
              }}
            />
          )}
        </Field>
        <Field label="Periods">
          {({ id }) => (
            <Select
              id={id}
              label="Periods"
              value={periods}
              options={PERIOD_COUNT_OPTIONS}
              onValueChange={setPeriods}
            />
          )}
        </Field>
        <Field label="Timezone">
          {({ id }) => (
            <Select
              id={id}
              label="Timezone"
              value={timezone}
              options={TIMEZONE_OPTIONS}
              onValueChange={setTimezone}
            />
          )}
        </Field>
        <SiteFilterField
          siteKey={siteKey}
          options={siteOptions}
          onSiteChange={onSiteChange}
        />
      </div>

      {query.isError && query.data !== undefined ? (
        <ExploreStaleBanner
          prefix="Showing previous retention matrix"
          error={query.error}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      <Section title="Cohort Retention Matrix" count={period}>
        {query.isPending ? (
          <State kind="loading">Computing retention cohorts…</State>
        ) : query.data === undefined ? (
          <ExploreQueryError
            error={query.error}
            fallback="Retention query failed."
            onRetry={() => {
              void query.refetch();
            }}
          />
        ) : (
          <RetentionMatrix data={query.data} />
        )}
      </Section>
    </>
  );
}
