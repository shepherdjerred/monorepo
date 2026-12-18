import { Button, HeaderBar, Section } from "@shepherdjerred/console-ui";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PromotionOverviewSchema } from "@shepherdjerred/ops-model/promotion/model.ts";
import { trpcClient } from "#client/trpc.ts";
import { RunPanel } from "./run-panel.tsx";
import { SourceGroups } from "./source-groups.tsx";
import { HistoryPanel } from "./history-panel.tsx";
import { time } from "./ui.tsx";
import { PromotionSpendSummary } from "./spend-summary.tsx";
import { sourceTimingSummary } from "./source-timing.ts";
import { ActivityLegend } from "./activity-strip.tsx";
import { RedditOutreachPanel } from "./reddit-outreach.tsx";
import { usePromotionTransport } from "./transport.tsx";

/**
 * The promotion report itself, without any app chrome: the Hub shell frames
 * it at `/promotion`, and the standalone local launcher adds its own bar.
 */
export function PromotionContent() {
  const initialSource =
    new URLSearchParams(location.search).get("source") ?? "";
  const [source, setSource] = useState(initialSource);
  const [showHistory, setShowHistory] = useState(initialSource !== "");
  const transport = usePromotionTransport();
  const overview = useQuery({
    queryKey: ["promotion", "run-summary", transport],
    queryFn: async ({ signal }) => {
      if (transport === "trpc") {
        return trpcClient.promotion.overview.query(undefined, { signal });
      }
      const response = await fetch("/api/v1/promotion", { signal });
      if (!response.ok) throw new Error("Could not read promotion results.");
      return PromotionOverviewSchema.parse(await response.json());
    },
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
  });
  const data = overview.data;
  const activity = new Map(
    (data?.sources ?? []).flatMap((item) =>
      item.activity === undefined ? [] : [[item.id, item.activity] as const],
    ),
  );
  const historyFor = (id: string) => {
    setSource(id);
    setShowHistory(true);
    const url = new URL(location.href);
    url.searchParams.set("source", id);
    // Outside any router (the standalone launcher shares this): keep the
    // entry's state, which Hub's router keys its history by.
    globalThis.history.replaceState(globalThis.history.state, "", url);
  };
  return (
    <>
      <title>The Storm promotion · Hub</title>
      <main className="ledger p-main">
        <HeaderBar
          titleId="main-heading"
          title="Promotion"
          meta={
            <>
              The Storm
              {data && ` · Updated ${time(data.readAt)}`}
            </>
          }
          actions={
            <Button
              onClick={() => {
                void overview.refetch();
              }}
            >
              Refresh
            </Button>
          }
        />
        {overview.isError && (
          <div role="alert" className="p-error">
            {overview.error.message}
            {data && " Showing the previous read; results may be stale."}
          </div>
        )}
        {overview.isPending && (
          <p role="status" className="p-pending">
            Reading the latest run…
          </p>
        )}
        {data && (
          <>
            <RedditOutreachPanel data={data.redditOutreach} />
            <RunPanel summary={data.lastRun} spend={data.spend} />
            {activity.size > 0 && <ActivityLegend />}
            <SourceGroups
              summary={sourceTimingSummary(data)}
              activity={activity}
              onHistory={historyFor}
            />
            <Section
              id="promotion-history"
              title="History, receipts and run details"
              actions={
                <Button
                  aria-expanded={showHistory}
                  onClick={() => {
                    setShowHistory(!showHistory);
                  }}
                >
                  {showHistory ? "Hide" : "Show"}
                </Button>
              }
            >
              {showHistory && (
                <HistoryPanel
                  data={data}
                  selected={source}
                  onSelect={setSource}
                />
              )}
              <p className="p-muted p-footnote">
                {data.scheduling === "manual"
                  ? "Runs start manually."
                  : "Scheduled sweeps: 8am, noon, 4pm and 8pm Pacific. Daily sources: 4–8pm."}{" "}
                <PromotionSpendSummary spend={data.spend} />
              </p>
            </Section>
          </>
        )}
      </main>
    </>
  );
}

/** The `/promotion` route; the Hub shell supplies the navigation around it. */
export function PromotionPage() {
  return <PromotionContent />;
}
