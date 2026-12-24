import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import {
  StaffModerationResponseSchema,
  type StaffModerationResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { ApiError } from "@shepherdjerred/storm-stats/client/api.ts";
import { formatDateTime } from "@shepherdjerred/storm-stats/client/format.ts";

const FORUM = "https://ts-mc.net/storm-stats";
const ForumViewerSchema = z.object({
  viewer: z
    .object({ id: z.number().int().positive(), username: z.string() })
    .nullable(),
  canView: z.boolean(),
});

async function fetchForum<T>(
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(`${FORUM}/${path}`, {
    credentials: "include",
    cache: "no-store",
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok)
    throw new ApiError(
      response.status === 403
        ? "Your forum account cannot view moderation records."
        : `Forum request failed (${String(response.status)}).`,
      response.status,
    );
  return schema.parse(await response.json());
}

export function useForumViewer() {
  return useQuery({
    queryKey: ["storm-forum-viewer"],
    queryFn: ({ signal }) => fetchForum("viewer", ForumViewerSchema, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });
}

/** The viewer the last settled access check allowed; a check in flight keeps it. */
function useConfirmedViewerId(viewer: ReturnType<typeof useForumViewer>) {
  const [confirmed, setConfirmed] = useState<number | null>(null);
  const allowed =
    !viewer.isError && viewer.data?.canView === true
      ? (viewer.data.viewer?.id ?? null)
      : null;
  if (allowed !== confirmed && !viewer.isFetching) setConfirmed(allowed);
  return confirmed;
}

export function ModerationView() {
  const viewer = useForumViewer();
  const confirmedViewerId = useConfirmedViewerId(viewer);
  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Moderation
          </h1>
          <p className="page-subtitle">
            Read-only staff evidence and player history.
          </p>
        </div>
      </PageHeader>
      {viewer.isFetching ? (
        <p>Checking forum access…</p>
      ) : viewer.isError ? (
        <p role="alert">
          Unable to verify forum access. Try reloading this page.
        </p>
      ) : viewer.data?.canView !== true || viewer.data.viewer === null ? (
        <p>
          Sign in to XenForo with an authorized staff account to view this page.
        </p>
      ) : null}
      {confirmedViewerId !== null &&
      !viewer.isError &&
      viewer.data?.canView === true &&
      viewer.data.viewer?.id === confirmedViewerId ? (
        <div hidden={viewer.isFetching}>
          <ModerationRecords
            key={confirmedViewerId}
            viewerId={confirmedViewerId}
          />
        </div>
      ) : null}
    </div>
  );
}

function ModerationRecords({ viewerId }: { readonly viewerId: number }) {
  const [input, setInput] = useState("");
  const [player, setPlayer] = useState("");
  const query = useQuery(moderationQueryOptions(viewerId, player));
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPlayer(input.trim());
        }}
        className="form-actions"
      >
        <label htmlFor="moderation-player">Player name or UUID</label>
        <input
          id="moderation-player"
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
          }}
        />
        <button className="btn" type="submit">
          Find player
        </button>
        <button
          className="btn"
          type="button"
          onClick={() => {
            setInput("");
            setPlayer("");
          }}
        >
          Recent records
        </button>
      </form>
      {renderQueryGate(
        {
          state: Loaded.fromQueryOutcome(query),
          refetch: () => {
            void query.refetch();
          },
        },
        "Loading records…",
        (data) => (
          <Records data={data} viewerId={viewerId} />
        ),
      )}
    </>
  );
}

export function moderationQueryOptions(viewerId: number, player: string) {
  return {
    queryKey: ["storm-moderation", viewerId, player],
    queryFn: async ({
      signal,
    }: {
      readonly signal: AbortSignal;
    }): Promise<QueryOutcome<StaffModerationResponse>> => {
      try {
        return {
          kind: "data",
          value: await fetchForum(
            player === ""
              ? "overview"
              : `player?player=${encodeURIComponent(player)}`,
            StaffModerationResponseSchema,
            signal,
          ),
        };
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.httpStatus === 401 ||
            error.httpStatus === 403 ||
            error.httpStatus === 404)
        )
          return { kind: "unavailable", error };
        throw error;
      }
    },
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
  };
}

function Records({
  data,
  viewerId,
}: {
  readonly data: StaffModerationResponse;
  readonly viewerId: number;
}) {
  return (
    <>
      <PlayerDetails data={data} />
      <MiningDetails data={data} />
      <section className="panel">
        <h2>Recent evidence and actions</h2>
        <p>
          These are abbreviated summaries; open evidence parts for each complete
          record. Signals support staff review and do not establish cheating.
          Historical records are limited to retained source data.
        </p>
        {data.records.length === 0 ? (
          <p>No records available.</p>
        ) : (
          <ol>
            {data.records.map(({ event, playerName, chunkCount }) => (
              <li key={event.eventId}>
                <strong>
                  {playerName ??
                    (event.type === "staff_evidence"
                      ? event.playerName
                      : event.playerUuid)}
                </strong>
                {" · "}
                <time dateTime={event.occurredAt}>
                  {formatDateTime(event.occurredAt)}
                </time>
                {" · "}
                {event.type === "staff_evidence"
                  ? `${event.source} / ${event.surface} / ${event.outcome}`
                  : `${event.action} by ${event.actorName}`}
                {event.type === "staff_evidence" ? (
                  <>
                    <p>{event.text}</p>
                    <p>{event.details}</p>
                  </>
                ) : (
                  <>
                    <p>{event.reason}</p>
                    {event.expiresAt === null ? null : (
                      <p>Expires {formatDateTime(event.expiresAt)}</p>
                    )}
                  </>
                )}
                {chunkCount === null ? null : (
                  <ChunkEvidence
                    viewerId={viewerId}
                    eventId={event.eventId}
                    count={chunkCount}
                  />
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function ChunkEvidence({
  viewerId,
  eventId,
  count,
}: {
  readonly viewerId: number;
  readonly eventId: string;
  readonly count: number;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const schema = z.strictObject({
    index: z.number().int(),
    count: z.number().int(),
    text: z.string(),
  });
  const query = useQuery({
    queryKey: ["storm-evidence-chunk", viewerId, eventId, index],
    queryFn: ({ signal }) =>
      fetchForum(
        `evidence?event=${encodeURIComponent(eventId)}&chunk=${String(index)}`,
        schema,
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

function PlayerDetails({ data }: { readonly data: StaffModerationResponse }) {
  return (
    <>
      {data.player === null ? null : (
        <section className="panel">
          <h2>{data.player.name}</h2>
          <p>
            Reported client brands:{" "}
            {data.brands.length === 0
              ? "No report available"
              : data.brands
                  .map(
                    (brand) =>
                      `${brand.brand} (${brand.platform}, ${brand.version})`,
                  )
                  .join(", ")}
            . Client reports can be incomplete or falsified; no complete mod
            list is available.
          </p>
          <p>
            Lifetime mining:{" "}
            {data.lifetimeMining === null
              ? "No snapshot available"
              : `${String(data.lifetimeMining.oresMined)} ore blocks and ${String(data.lifetimeMining.blocksMined)} total blocks`}
            . These totals include all recorded game modes and are not a
            cheating assessment.
          </p>
        </section>
      )}
      {data.standing === null ? null : (
        <section className="panel">
          <h2>Current moderation status</h2>
          <p>
            Ban: {standingStatus(data.standing.banned)}. Mute:{" "}
            {standingStatus(data.standing.muted)}.{" "}
            {data.standing.capturedAt === null
              ? "No current server snapshot is available."
              : `Last reported ${formatDateTime(data.standing.capturedAt)}; unavailable or stale sources are shown as unknown.`}
          </p>
        </section>
      )}
    </>
  );
}

function standingStatus(value: boolean | null): string {
  if (value === null) return "Unknown";
  return value ? "Active" : "Inactive";
}

function MiningDetails({ data }: { readonly data: StaffModerationResponse }) {
  return (
    <>
      {data.mining === null ? null : (
        <section className="panel">
          <h2>Diamond mining · last 7 days</h2>
          <p>
            {data.mining.samples === 0
              ? "No eligible mining samples yet."
              : `${String(data.mining.diamondOre)} diamond ore blocks, ${String(data.mining.otherBlocks)} other blocks, ${(data.mining.activeMs / 3_600_000).toFixed(2)} estimated mining hours; ${data.mining.activeMs === 0 ? "rate unavailable" : `${((data.mining.diamondOre * 3_600_000) / data.mining.activeMs).toFixed(1)} diamond ore per estimated hour`}.`}
          </p>
          <p>
            Estimated active time is based on intervals between block breaks.{" "}
            {String(data.mining.placedOreExcluded)} recently placed ore blocks
            were excluded; older placements may not be known. Small samples and
            gameplay differences can make rates misleading.
          </p>
        </section>
      )}
    </>
  );
}
