import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { CompareUnavailable } from "#src/components/compare/compare-states.tsx";
import { CompareView } from "#src/components/compare/compare-view.tsx";
import {
  LiveLoading,
  LiveUnavailable,
} from "#src/components/live/live-shell.tsx";
import { track } from "#src/lib/analytics.ts";
import { compareFailure } from "#src/lib/compare/compare-errors.ts";
import {
  accessRefusalIn,
  refusalLead,
  refusalText,
} from "#src/lib/query/access-refusal.ts";
import { retryRead } from "#src/lib/query/retry-read.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useConsumerCompareParams } from "#src/lib/routes/route-params.ts";

/** Two players side by side. */
export function ConsumerCompare() {
  const { leftPlayerId, rightPlayerId } = useConsumerCompareParams();
  const trpc = useTRPC();
  const compare = useQuery(
    trpc.consumerPlayer.compare.queryOptions(
      { leftPlayerId, rightPlayerId },
      { retry: retryRead(3) },
    ),
  );
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || (!compare.isSuccess && !compare.isError)) return;
    opened.current = true;
    track("compare_opened", {
      outcome: compare.isSuccess ? "succeeded" : "failed",
    });
  }, [compare.isError, compare.isSuccess]);

  // Scope is re-resolved on every read: `strict` drops the retained pair when
  // a refresh fails, so a comparison never outlives the access behind it.
  const loaded = Loaded.strict(Loaded.fromQuery(compare, ["compare"]));
  if (loaded.status === "loading") return <LiveLoading />;
  if (loaded.status === "error") {
    const failure = compareFailure(compare.error);
    if (failure === "not_found") {
      return <CompareUnavailable title="These players were not found" />;
    }
    if (failure === "same_person") {
      return <CompareUnavailable title="Choose two different players" />;
    }
    const refusal = accessRefusalIn(compare.error);
    // Only an outage can pass; the other refusals are the answer.
    if (refusal !== null && refusal !== "servers_unavailable") {
      return <CompareUnavailable title={refusalText(refusal)} />;
    }
    return (
      <LiveUnavailable
        title={refusalLead(
          compare.error,
          "This comparison could not be loaded",
        )}
        onRetry={() => void compare.refetch()}
      />
    );
  }
  return <CompareView data={loaded.data} />;
}
