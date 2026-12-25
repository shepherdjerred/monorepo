import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { StaffEvidenceResponseSchema } from "@shepherdjerred/storm-stats/shared/staff-retention.ts";
import { fetchForum } from "@shepherdjerred/storm-stats/client/api.ts";

/** Opens one safety record's original JSON, a part at a time. */
export function ChunkEvidence({
  viewerId,
  eventId,
  count,
}: {
  readonly viewerId: number;
  readonly eventId: string;
  readonly count: number;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const query = useQuery({
    queryKey: ["storm-evidence-chunk", viewerId, eventId, index],
    queryFn: ({ signal }) =>
      fetchForum(
        `evidence?event=${encodeURIComponent(eventId)}&chunk=${String(index)}`,
        StaffEvidenceResponseSchema,
        signal,
      ),
    enabled: index !== null,
    retry: false,
    gcTime: 0,
  });
  return (
    <div>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setIndex(index === null ? 0 : null);
        }}
      >
        {index === null ? "View evidence parts" : "Close evidence"}
      </button>
      {index === null ? null : (
        <>
          <p>
            Part {index + 1} of {count}. Original JSON, split into parts.
          </p>
          <button
            type="button"
            className="btn"
            disabled={index === 0}
            onClick={() => {
              setIndex(index - 1);
            }}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn"
            disabled={index + 1 >= count}
            onClick={() => {
              setIndex(index + 1);
            }}
          >
            Next
          </button>
          {query.isFetching ? (
            <p>Loading part…</p>
          ) : query.isError ? (
            <p role="alert">Unable to load this part.</p>
          ) : query.data !== undefined && "expired" in query.data ? (
            <p>{query.data.message}</p>
          ) : (
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {query.data?.text}
            </pre>
          )}
        </>
      )}
    </div>
  );
}
