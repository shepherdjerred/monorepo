import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, type ReactNode } from "react";

export function SyncView(): ReactNode {
  const { inspector, inspect, showToast } = useWorkbench();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const syncQuery = useQuery(trpc.sync.status.queryOptions());

  const verifyMutation = useMutation(
    trpc.sync.verifyAll.mutationOptions({
      onSuccess: (res) => {
        void queryClient.invalidateQueries({
          queryKey: trpc.sync.status.queryKey(),
        });
        showToast(
          `Verified all ${String(res.syncedCount)} adapters · 0 errors`,
          false,
        );
      },
    }),
  );

  return (
    <section className="view-panel" aria-label="Sync and Pipeline">
      <LoadingBlock values={{ data: Loaded.fromQuery(syncQuery) }}>
        {({ data }) => (
          <>
            <div className="sheet" style={{ flexShrink: 0 }}>
              <div className="sheet-bar">
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <h1 className="sheet-title">
                    4-Tier Swappable Adapters &amp; Credential Isolation
                  </h1>
                  <span className="st-pill auto">
                    <span className="dot" aria-hidden="true" />
                    {data.syncedCount}/{data.totalAccounts} Synced ·{" "}
                    {data.rescuedCount} Monarch Gaps Rescued
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-forest btn-sm"
                  disabled={verifyMutation.isPending}
                  onClick={() => {
                    verifyMutation.mutate();
                  }}
                >
                  {verifyMutation.isPending
                    ? "Verifying 29 sources…"
                    : "Verify All Adapters"}
                </button>
              </div>
            </div>

            <div className="sheet table-sheet">
              <div
                className="table-scroll scroller"
                tabIndex={0}
                role="region"
                aria-label="Adapter matrix"
              >
                <table className="wb-table is-compact">
                  <thead>
                    <tr>
                      <th scope="col">Adapter</th>
                      <th scope="col">
                        Covered Accounts &amp; Truth Precedence
                      </th>
                      <th scope="col" className="num">
                        Accts
                      </th>
                      <th scope="col">Status</th>
                      <th scope="col">Sync</th>
                      <th scope="col">Class</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.tiers.map((group) => (
                      <Fragment key={group.tier}>
                        <tr className="tier-divider">
                          <td colSpan={6}>{group.tier}</td>
                        </tr>
                        {group.rows.map((c) => {
                          const isSel =
                            inspector.type === "connector" &&
                            inspector.id === c.id;
                          return (
                            <tr
                              key={c.id}
                              className={isSel ? "is-selected" : undefined}
                              onClick={() => {
                                inspect({ type: "connector", id: c.id });
                              }}
                            >
                              <td
                                style={{
                                  fontWeight: 600,
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {c.name}
                              </td>
                              <td className="muted" style={{ fontSize: 11.5 }}>
                                {c.covers}
                              </td>
                              <td className="num">
                                {c.count > 0 ? c.count : "Feed"}
                              </td>
                              <td>
                                <span className="st-pill auto">
                                  <span className="dot" aria-hidden="true" />
                                  {c.status}
                                </span>
                              </td>
                              <td
                                className="mono subtle"
                                style={{ whiteSpace: "nowrap", fontSize: 11 }}
                              >
                                {verifyMutation.isPending
                                  ? "Verifying…"
                                  : c.lastSync}
                              </td>
                              <td>
                                <span className={`class-pill ${c.cls}`}>
                                  {c.clsLabel}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  marginBottom: 5,
                  padding: "0 2px",
                }}
              >
                <span className="eyebrow" style={{ whiteSpace: "nowrap" }}>
                  5-Provider Always-On IMAP (packages/mailbox · MailboxFolder ·
                  Mailbox-Automation Vault)
                </span>
                <span
                  className="mono subtle"
                  style={{ fontSize: 10, whiteSpace: "nowrap" }}
                >
                  Click mailbox to inspect
                </span>
              </div>
              <div className="imap-grid">
                {data.imapProviders.map((p) => {
                  const isSel =
                    inspector.type === "imap" && inspector.id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`imap-card ${isSel ? "is-selected" : ""}`}
                      onClick={() => {
                        inspect({ type: "imap", id: p.id });
                      }}
                    >
                      <div className="imap-name">{p.name}</div>
                      <div className="imap-src">{p.sources}</div>
                      <div className="imap-meta">
                        <span>● IDLE</span>
                        <span>{p.parsed30d}/30d</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </LoadingBlock>
    </section>
  );
}
