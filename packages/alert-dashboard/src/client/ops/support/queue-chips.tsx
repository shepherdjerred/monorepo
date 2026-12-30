import { Chip } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { formatInstant } from "#client/time.ts";
import { SupportCounts } from "#shared/support-counts";

const queues = [
  ["needsReply", "Needs reply", "needs-reply"],
  ["draftsToReview", "Drafts to review", "drafts"],
  ["overdue", "Overdue", "overdue"],
  ["deliveryProblems", "Delivery problems", "delivery-problems"],
] as const;
const supportHost = "https://support.tailnet-1a49.ts.net";

async function readCounts(signal: AbortSignal) {
  const response = await fetch("/api/support/counts", {
    signal,
    cache: "no-store",
  });
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error("Support counts unavailable");
  return SupportCounts.parse(await response.json());
}

export function SupportQueueChips(): React.JSX.Element | null {
  const query = useQuery({
    queryKey: ["support-operator-counts"],
    queryFn: ({ signal }) => readCounts(signal),
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: 60_000,
    retry: false,
  });
  if (query.data === null || !query.isFetchedAfterMount) return null;
  return (
    <LoadingBlock values={{ counts: Loaded.fromQuery(query) }}>
      {({ counts }) =>
        counts === null ? null : (
          <div className="ui-chips" aria-label="Support queues">
            {queues.map(([key, label, view]) => (
              <Chip
                key={key}
                label={label}
                value={query.isRefetchError ? "Unknown" : counts[key]}
                title={
                  query.isRefetchError
                    ? "Support counts unavailable"
                    : `Updated ${formatInstant(counts.updatedAt)}`
                }
                href={`${supportHost}/?view=${view}`}
              />
            ))}
          </div>
        )
      }
    </LoadingBlock>
  );
}
