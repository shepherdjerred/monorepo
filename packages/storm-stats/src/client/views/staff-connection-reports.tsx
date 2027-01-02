import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  ConnectionReportCodeSchema,
  ConnectionReportSchema,
  ConnectionReportsSchema,
  type ConnectionReport,
} from "@shepherdjerred/storm-stats/shared/connection-diagnostics.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  formatDateTime,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

import "@shepherdjerred/storm-stats/client/styles/connection-reports.css";

const REPORTS = "/api/staff/connection-reports";

async function fetchReport(code: string, signal: AbortSignal) {
  const response = await fetch(`${REPORTS}/lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({ code }),
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? "This report is unavailable or expired."
        : "The connection report could not be loaded.",
    );
  }
  return ConnectionReportSchema.parse(await response.json());
}

function ReportTimeline({ report }: { readonly report: ConnectionReport }) {
  const [index, setIndex] = useState(report.samples.length - 1);
  const second = report.samples[index];
  if (second === undefined) throw new Error("Missing diagnostic sample");
  return (
    <section
      className="connection-report-details"
      aria-label="Timeout timeline"
    >
      <h3>
        {report.playerName} · {formatDateTime(report.occurredAt)}
      </h3>
      <label>
        Seconds before timeout
        <input
          type="range"
          min={0}
          max={report.samples.length - 1}
          value={index}
          aria-valuetext={`${String(second.ageSeconds)} seconds before timeout`}
          onChange={(event) => {
            setIndex(event.currentTarget.valueAsNumber);
          }}
        />
      </label>
      <div className="connection-report-reading">
        <strong>{second.ageSeconds}s before timeout</strong>
        <dl>
          <div>
            <dt>Last matched reply</dt>
            <dd>{formatPing(second.lastRttMs)}</dd>
          </div>
          <div>
            <dt>Oldest unanswered check</dt>
            <dd>{formatPing(second.oldestPendingMs)}</dd>
          </div>
          <div>
            <dt>Checks sent / replies</dt>
            <dd>
              {second.keepalivesSent} / {second.replies}
            </dd>
          </div>
          <div>
            <dt>Chunks queued</dt>
            <dd>{formatInt(second.chunksSent)}</dd>
          </div>
          <div>
            <dt>Bytes out / in</dt>
            <dd>
              {formatInt(second.outboundBytes)} /{" "}
              {formatInt(second.inboundBytes)}
            </dd>
          </div>
        </dl>
      </div>
      <p className="panel-subtitle">
        Byte counts describe uncompressed game packets. Proxy delivery and WAN
        measurements are unavailable for this report.
      </p>
      <details>
        <summary>View all recorded seconds</summary>
        <ol>
          {report.samples.map((sample) => (
            <li key={sample.ageSeconds}>
              {sample.ageSeconds}s before timeout · {sample.keepalivesSent} sent
              {" · "}
              {sample.replies} replies · {sample.chunksSent} chunks
              {" · "}Pending {formatPing(sample.oldestPendingMs)}
              {" · "}Last reply {formatPing(sample.lastRttMs)}
              {" · "}
              {formatInt(sample.outboundBytes)} bytes out
              {" · "}
              {formatInt(sample.inboundBytes)} bytes in
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}

function SelectedReport({ code }: { readonly code: string }) {
  const query = useQuery({
    queryKey: ["storm-stats", "staff", "connection-report", code],
    queryFn: ({ signal }) => fetchReport(code, signal),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  return renderQueryGate(
    {
      state: Loaded.strict(Loaded.fromQuery(query)),
      refetch: () => {
        void query.refetch();
      },
    },
    "Loading connection report…",
    (report) => <ReportTimeline report={report} />,
  );
}

export function StaffConnectionReports() {
  const recent = useApiQuery(
    `${REPORTS}/recent`,
    ConnectionReportsSchema,
    "staff",
  );
  const [code, setCode] = useState<string | null>(null);
  const [entry, setEntry] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <section
      className="panel connection-reports"
      aria-labelledby="connection-reports"
    >
      <div className="panel-header">
        <h2 id="connection-reports">Connection reports</h2>
      </div>
      <p className="panel-subtitle">
        Inspect up to 90 seconds of game connection data before a timeout.
        Reports are available for seven days.
      </p>
      <form
        className="connection-report-search"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = ConnectionReportCodeSchema.safeParse(
            entry.trim().toUpperCase(),
          );
          setInvalid(!parsed.success);
          setCode(parsed.success ? parsed.data : null);
        }}
      >
        <div className="field">
          <label htmlFor="connection-report-code">Report code</label>
          <input
            id="connection-report-code"
            aria-invalid={invalid}
            value={entry}
            autoComplete="off"
            maxLength={12}
            onChange={(event) => {
              setEntry(event.currentTarget.value);
              setInvalid(false);
            }}
          />
        </div>
        <button type="submit" className="btn">
          Find report
        </button>
      </form>
      {invalid ? (
        <p role="status">
          Enter the 12 characters from the player’s report code.
        </p>
      ) : null}
      {renderQueryGate(recent, "Loading recent reports…", (reports) =>
        reports.length === 0 ? (
          <p>No timeout reports in the last seven days.</p>
        ) : (
          <div className="field">
            <label htmlFor="recent-connection-reports">Recent reports</label>
            <select
              id="recent-connection-reports"
              value={
                reports.some((report) => report.code === code)
                  ? (code ?? "")
                  : ""
              }
              onChange={(event) => {
                setCode(event.currentTarget.value || null);
              }}
            >
              <option value="">Select a report</option>
              {reports.map((report) => (
                <option key={report.code} value={report.code}>
                  {report.playerName} · {formatDateTime(report.occurredAt)}
                </option>
              ))}
            </select>
          </div>
        ),
      )}
      {code === null ? null : <SelectedReport key={code} code={code} />}
    </section>
  );
}
