/** The last seconds of a connection that timed out. */
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Panel, Select, StatTiles } from "@shepherdjerred/storm-theme/react";
import {
  ConnectionReportCodeSchema,
  ConnectionReportSchema,
  ConnectionReportsSchema,
  type ConnectionReport,
} from "@shepherdjerred/storm-stats/shared/connection-diagnostics.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatDateTime,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

const REPORTS = "/api/staff/connection-reports";

const FAILURES: Readonly<Record<number, string>> = {
  404: "This report is unavailable or expired.",
};

/** The code goes in the body, so it stays out of addresses and logs. */
async function fetchReport(code: string, signal: AbortSignal) {
  const response = await fetch(`${REPORTS}/lookup`, {
    signal,
    method: "POST",
    cache: "no-store",
    body: JSON.stringify({ code }),
    headers: { accept: "application/json", "Content-Type": "application/json" },
  });
  if (response.ok) return ConnectionReportSchema.parse(await response.json());
  throw new Error(
    FAILURES[response.status] ?? "The connection report couldn't be loaded.",
  );
}

/** Moves through the recorded seconds, oldest first. */
function SecondSlider({
  report,
  index,
  onPick,
}: {
  readonly report: ConnectionReport;
  readonly index: number;
  readonly onPick: (index: number) => void;
}) {
  const age = report.samples[index]?.ageSeconds ?? 0;
  return (
    <label className="staffSlider">
      Seconds before timeout
      <input
        type="range"
        value={index}
        min={0}
        max={report.samples.length - 1}
        onChange={({ currentTarget }) => {
          onPick(currentTarget.valueAsNumber);
        }}
        aria-valuetext={`${String(age)} seconds before timeout`}
      />
    </label>
  );
}

function Timeline({ report }: { readonly report: ConnectionReport }) {
  const [index, setIndex] = useState(report.samples.length - 1);
  const second = report.samples[index];
  if (second === undefined) throw new Error("Missing diagnostic sample");
  return (
    <section aria-label="Timeout timeline">
      <h3>
        {report.playerName} · {formatDateTime(report.occurredAt)}
      </h3>
      <SecondSlider report={report} index={index} onPick={setIndex} />
      <p>
        <b>{second.ageSeconds}s before timeout</b>
      </p>
      <StatTiles
        items={[
          {
            key: "rtt",
            value: formatPing(second.lastRttMs),
            label: "last matched reply",
          },
          {
            key: "pending",
            value: formatPing(second.oldestPendingMs),
            label: "oldest unanswered check",
          },
          {
            key: "checks",
            value: `${formatInt(second.keepalivesSent)} / ${formatInt(second.replies)}`,
            label: "checks sent / replies",
          },
          {
            key: "chunks",
            value: formatInt(second.chunksSent),
            label: "chunks queued",
          },
          {
            key: "bytes",
            value: `${formatInt(second.outboundBytes)} / ${formatInt(second.inboundBytes)}`,
            label: "bytes out / in",
          },
        ]}
      />
      <p className="stormMuted">
        Bytes are game packets before compression. There are no proxy or
        internet measurements for this report.
      </p>
      <details className="serverDetails">
        <summary>Every recorded second</summary>
        <ol className="staffSeconds">
          {report.samples.map((sample) => (
            <li key={sample.ageSeconds}>
              {sample.ageSeconds}s before · {sample.keepalivesSent} sent ·{" "}
              {sample.replies} replies · {sample.chunksSent} chunks · waiting{" "}
              {formatPing(sample.oldestPendingMs)} · last reply{" "}
              {formatPing(sample.lastRttMs)} · {formatInt(sample.outboundBytes)}{" "}
              bytes out · {formatInt(sample.inboundBytes)} bytes in
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}

function Report({ code }: { readonly code: string }) {
  const query = useQuery({
    queryKey: ["storm-stats", "staff", "connection-report", code],
    queryFn: ({ signal }) => fetchReport(code, signal),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  return (
    <QueryRegion
      query={{
        state: Loaded.strict(Loaded.fromQuery(query)),
        refetch: () => {
          void query.refetch();
        },
      }}
      label="Loading the report"
    >
      {(report) => <Timeline report={report} />}
    </QueryRegion>
  );
}

export function ConnectionReports() {
  const recent = useApiQuery(
    `${REPORTS}/recent`,
    ConnectionReportsSchema,
    "staff",
  );
  const [code, setCode] = useState<string | null>(null);
  const [entry, setEntry] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <Panel
      variant="minor"
      title="Connection reports"
      note="Up to 90 seconds before a timeout, kept for seven days"
    >
      <form
        className="serverFilters"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = ConnectionReportCodeSchema.safeParse(
            entry.trim().toUpperCase(),
          );
          setInvalid(!parsed.success);
          setCode(parsed.success ? parsed.data : null);
        }}
      >
        <label className="staffField">
          Report code
          <input
            aria-invalid={invalid}
            aria-describedby={invalid ? "report-code-error" : undefined}
            value={entry}
            autoComplete="off"
            maxLength={12}
            onChange={(event) => {
              setEntry(event.currentTarget.value);
              setInvalid(false);
            }}
          />
        </label>
        <button type="submit" className="statsButton">
          Find report
        </button>
      </form>
      {invalid ? (
        <p id="report-code-error" role="status">
          Enter the 12 characters from the player&rsquo;s report code.
        </p>
      ) : null}
      <QueryRegion query={recent} label="Loading recent reports">
        {(reports) =>
          reports.length === 0 ? (
            <p>No timeout reports in the last seven days.</p>
          ) : (
            <Select
              label="Recent reports"
              value={reports.find((report) => report.code === code)?.code ?? ""}
              options={[
                { value: "", label: "Choose a report" },
                ...reports.map((report) => ({
                  value: report.code,
                  label: `${report.playerName} · ${formatDateTime(report.occurredAt)}`,
                })),
              ]}
              onChange={(next) => {
                setCode(next === "" ? null : next);
              }}
            />
          )
        }
      </QueryRegion>
      {code === null ? null : <Report key={code} code={code} />}
    </Panel>
  );
}
