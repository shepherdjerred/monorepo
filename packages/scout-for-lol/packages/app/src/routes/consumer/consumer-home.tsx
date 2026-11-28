import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { HomeLoading } from "#src/components/home/home-shell.tsx";
import { HomeView } from "#src/components/home/home-view.tsx";
import { LiveUnavailable } from "#src/components/live/live-shell.tsx";
import { track } from "#src/lib/analytics.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** What the viewer's friends have been doing, across every server they share. */
export function ConsumerHome() {
  const trpc = useTRPC();
  const overview = useQuery(trpc.consumerHome.overview.queryOptions());
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || (!overview.isSuccess && !overview.isError)) return;
    opened.current = true;
    track("home_opened", {
      outcome: overview.isSuccess ? "succeeded" : "failed",
    });
  }, [overview.isError, overview.isSuccess]);

  // Scope is re-resolved on every read: `strict` drops the retained page when
  // a refresh fails, so Home never outlives the access behind it.
  const loaded = Loaded.strict(Loaded.fromQuery(overview, ["home"]));
  if (loaded.status === "loading") return <HomeLoading />;
  return loaded.status === "error" ? (
    <LiveUnavailable
      title="Home could not be loaded"
      onRetry={() => void overview.refetch()}
    />
  ) : (
    <HomeView home={loaded.data} now={overview.dataUpdatedAt} />
  );
}
