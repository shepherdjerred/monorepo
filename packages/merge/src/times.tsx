import { RelativeTime } from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  MergeTimingSchema,
  type MergeTiming,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Timer } from "lucide-react";
import "./times.css";
import { denied, duration, labels, queueKey } from "./queue-model.ts";

async function readTimes(
  id: string,
  signal: AbortSignal,
  scope: string,
  client: QueryClient,
): Promise<QueryOutcome<MergeTiming>> {
  const response = await fetch("/api/merge/v1/" + id + "/timing", {
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (response.status === 401 || response.status === 403) {
    // Timing shares the queue's operator verifier. Retire any older list
    // read before replacing its data with the authoritative denial.
    const key = queueKey(scope);
    await client.cancelQueries({ queryKey: key, exact: true });
    if (!signal.aborted) client.setQueryData(key, denied);
    return denied;
  }
  if (response.status === 404)
    return { kind: "unavailable", error: "Timing unavailable." };
  if (!response.ok) throw new Error("Timing unavailable.");
  const report = MergeTimingSchema.parse(await response.json());
  if (report.id !== id)
    throw new Error("Timing does not match the selected batch.");
  return { kind: "data", value: report };
}

type Attempt = MergeTiming["attempts"][number];

function Breakdown({ attempt }: { attempt: Attempt }) {
  const segments = [
    { label: "Queue", time: attempt.queueMs },
    { label: "Verification", time: attempt.verificationMs },
    { label: "Landing", time: attempt.landingMs },
    { label: "Main CI proof", time: attempt.mainProofMs },
  ].filter((segment) => segment.time !== null);
  const total = segments.reduce((sum, segment) => sum + (segment.time ?? 0), 0);
  return (
    <>
      <div className="mq-block-head">
        <h3 className="mq-line">
          <Timer size={16} aria-hidden />
          Attempt {attempt.attempt} timing
        </h3>
        <strong>{duration(total)} tracked</strong>
      </div>
      {total === 0 ? null : (
        <div className="mq-track" aria-hidden>
          {segments.map(({ label, time }) => (
            <span key={label} style={{ flexGrow: time ?? 0 }} />
          ))}
        </div>
      )}
      <dl className="mq-durations">
        {segments.map(({ label, time }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{duration(time ?? 0)}</dd>
          </div>
        ))}
      </dl>
      {attempt.ciMs === null ? null : (
        <p>
          Woodpecker ran for {duration(attempt.ciMs)}. CI can overlap this
          timeline.
        </p>
      )}
    </>
  );
}

export function AttemptTimes({
  batch,
  scope,
}: {
  batch: MergeStatus;
  scope: string;
}) {
  const client = useQueryClient();
  const timing = useQuery({
    queryKey: [
      ...queueKey(scope),
      batch.id,
      batch.attempt,
      batch.revision,
      "timing",
    ],
    queryFn: ({ signal }) => readTimes(batch.id, signal, scope, client),
    gcTime: 0,
    retry: false,
    refetchInterval: batch.terminal ? false : 30_000,
  });
  return (
    <section className="mq-block mq-times" aria-label="Attempt timing">
      <LoadingBlock
        values={{ timing: Loaded.fromQueryOutcome(timing) }}
        fallback={<p>Loading attempt timing…</p>}
        renderError={() => (
          <p>
            Timing unavailable. Submitted{" "}
            <RelativeTime value={batch.createdAt} />.
          </p>
        )}
      >
        {({ timing: report }, meta) => {
          const current = report.attempts.find(
            (entry) => entry.attempt === batch.attempt,
          );
          const history = report.attempts.filter(
            (entry) => entry.attempt < batch.attempt,
          );
          return (
            <>
              {meta.errors.length > 0 ? (
                <p role="status">Timing may be out of date.</p>
              ) : null}
              {current ? (
                <Breakdown attempt={current} />
              ) : (
                <p>Waiting for timing data.</p>
              )}
              {history.length === 0 ? null : (
                <details>
                  <summary>Previous attempts ({history.length})</summary>
                  {history.toReversed().map((entry) => (
                    <p key={entry.attempt}>
                      <strong>
                        Attempt {entry.attempt} · {labels[entry.state]}
                      </strong>{" "}
                      · <RelativeTime value={entry.startedAt} />
                      <br />
                      {entry.reason}
                    </p>
                  ))}
                </details>
              )}
            </>
          );
        }}
      </LoadingBlock>
    </section>
  );
}
