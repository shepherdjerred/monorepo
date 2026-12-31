import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { SourceStatus } from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

const STATUS_LABELS: Readonly<Record<SourceStatus, string>> = {
  connected: "Connected",
  stale: "Out of date",
  needs_login: "Needs login",
  failing: "Failing",
  not_configured: "Not set up",
};

function formatTime(iso: string | null): string {
  return iso === null
    ? "Never"
    : new Date(iso).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
}

export function SyncView(): ReactNode {
  const trpc = useTRPC();
  const sourcesQuery = useQuery(trpc.sources.list.queryOptions());

  return (
    <section className="view-panel" aria-label="Sources">
      <LoadingBlock values={{ sources: Loaded.fromQuery(sourcesQuery) }}>
        {({ sources }) => (
          <div className="sheet table-sheet">
            <div className="sheet-bar">
              <h1 className="sheet-title">Sources</h1>
            </div>
            <div
              className="table-scroll scroller"
              tabIndex={0}
              role="region"
              aria-label="Sources"
            >
              <table className="wb-table is-compact">
                <thead>
                  <tr>
                    <th scope="col">Source</th>
                    <th scope="col">Accounts</th>
                    <th scope="col">Status</th>
                    <th scope="col">Last update</th>
                  </tr>
                </thead>
                <tbody>
                  {sources.map((source) => (
                    <tr key={source.id}>
                      <td>{source.name}</td>
                      <td className="muted">{source.accounts.join(", ")}</td>
                      <td>
                        <span
                          className={`st-pill ${source.status === "connected" ? "auto" : "review"}`}
                        >
                          {STATUS_LABELS[source.status]}
                        </span>
                        {source.detail === null ? null : (
                          <div className="muted">{source.detail}</div>
                        )}
                      </td>
                      <td className="muted">
                        {formatTime(source.lastSuccessAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </LoadingBlock>
    </section>
  );
}
