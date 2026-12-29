import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  HeaderBar,
  Select,
  Tabs,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { useSearchUpdate } from "@shepherdjerred/console-client";
import { useSiteOptions } from "#client/components/filters.tsx";
import { ExploreFunnelPanel } from "#client/pages/explore-funnel.tsx";
import { ExploreRetentionPanel } from "#client/pages/explore-retention.tsx";
import { ExploreTrendsPanel } from "#client/pages/explore-trends.tsx";
import { useTRPC } from "#client/trpc.ts";

export type ExploreTab = "trends" | "funnel" | "retention";

const EXPLORE_TABS = [
  { value: "trends", label: "Trends" },
  { value: "funnel", label: "Funnel" },
  { value: "retention", label: "Retention" },
] as const;

const DAY_OPTIONS: readonly PickerOption[] = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

const DEFAULT_EVENTS = [
  "$pageview",
  "$pageleave",
  "$rageclick",
  "$dead_click",
  "get_started_click",
  "guild_installed",
  "first_subscription_created",
  "first_core_output_delivered",
  "storm_session_started",
  "streambot_play_requested",
] as const;

export function ExplorePage({
  tab,
  days,
  siteKey,
}: {
  readonly tab: ExploreTab;
  readonly days: 7 | 30 | 90;
  readonly siteKey: string | undefined;
}): React.JSX.Element {
  const trpc = useTRPC();
  const updateSearch = useSearchUpdate();

  const schema = useQuery(
    trpc.schema.queryOptions({ days: 90, stage: "prod" }),
  );
  const siteOptions = useSiteOptions();

  const eventOptions = useMemo<PickerOption[]>(() => {
    const seen = new Set<string>();
    const options: PickerOption[] = [];
    for (const item of schema.data?.events ?? []) {
      seen.add(item.event);
      options.push({
        value: item.event,
        label: item.event,
      });
    }
    for (const fallback of DEFAULT_EVENTS) {
      if (!seen.has(fallback)) {
        options.push({ value: fallback, label: fallback });
      }
    }
    return options;
  }, [schema.data?.events]);

  const handleSiteChange = (next: string | undefined): void => {
    updateSearch({ siteKey: next });
  };

  return (
    <main id="main" className="an-main">
      <title>Explore · Analytics</title>
      <HeaderBar
        title="Explore"
        titleId="main-heading"
        tabs={
          <Tabs
            label="Explorer mode"
            options={EXPLORE_TABS}
            value={tab}
            onChange={(next) => {
              updateSearch({ tab: next });
            }}
          />
        }
        actions={
          <Select
            label="Time window"
            value={String(days)}
            options={DAY_OPTIONS}
            onValueChange={(next) => {
              updateSearch({ days: next });
            }}
          />
        }
      />

      {tab === "trends" ? (
        <ExploreTrendsPanel
          days={days}
          siteKey={siteKey}
          eventOptions={eventOptions}
          siteOptions={siteOptions}
          onSiteChange={handleSiteChange}
        />
      ) : tab === "funnel" ? (
        <ExploreFunnelPanel
          days={days}
          siteKey={siteKey}
          eventOptions={eventOptions}
          siteOptions={siteOptions}
          onSiteChange={handleSiteChange}
        />
      ) : (
        <ExploreRetentionPanel
          days={days}
          siteKey={siteKey}
          eventOptions={eventOptions}
          siteOptions={siteOptions}
          onSiteChange={handleSiteChange}
        />
      )}
    </main>
  );
}
