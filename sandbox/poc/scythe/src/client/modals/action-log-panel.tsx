import { useId, type ReactElement } from "react";
import { Loaded, LoadingBlock } from "#client/app/loaded.tsx";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { trpc } from "#client/app/trpc.ts";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import { formatHexShort } from "#shared/hex-labels.ts";

const LedgerDeltaSchema = z.object({
  kind: z.string(),
  seatIndex: z.number().nullable(),
  description: z.string(),
  amount: z.number().optional(),
  hexId: z.string().optional(),
});

type ActionLogPanelProps = {
  readonly open: boolean;
  readonly gameId: string;
  readonly liveSeq: number;
  readonly onClose: () => void;
};

export function ActionLogPanel({
  open,
  gameId,
  liveSeq,
  onClose,
}: ActionLogPanelProps): ReactElement | null {
  const baseId = useId();
  const replaySeq = useUiSelector((s) => s.context.replaySeq);
  const ledgerQuery = useQuery({
    ...trpc.games.getLedger.queryOptions({ gameId }),
    enabled: open,
  });
  const loadedLedger = Loaded.fromQuery(ledgerQuery);

  if (!open) {
    return null;
  }

  const sliderVal = replaySeq ?? liveSeq;

  return (
    <dialog
      aria-labelledby={`${baseId}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      ref={(el) => {
        if (el !== null && !el.open) {
          el.showModal();
        }
      }}
    >
      <div className="dialog-header">
        <h1 id={`${baseId}-title`}>Action Ledger &amp; Replay Scrubber</h1>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="dialog-body">
        <div className="action-composer">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <label htmlFor={`${baseId}-scrubber`}>
              Replay Timeline: Seq <strong>{String(sliderVal)}</strong> /{" "}
              {String(liveSeq)}
            </label>
            {replaySeq === null ? (
              <span className="badge badge-success">Live</span>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  uiStore.trigger.setReplaySeq({ seq: null });
                }}
              >
                Return to Live
              </button>
            )}
          </div>
          <input
            id={`${baseId}-scrubber`}
            type="range"
            min={0}
            max={Math.max(0, liveSeq)}
            value={sliderVal}
            onChange={(e) => {
              const nextSeq = Number(e.target.value);
              uiStore.trigger.setReplaySeq({
                seq: nextSeq >= liveSeq ? null : nextSeq,
              });
            }}
          />
        </div>

        <LoadingBlock
          value={loadedLedger}
          fallback={<p>Loading command ledger...</p>}
          renderError={(errors) => (
            <div role="alert" className="error-banner">
              Failed to load ledger: {Loaded.messageOf(errors[0].error)}
            </div>
          )}
        >
          {(ledger) => (
            <ul className="ledger-list">
              {[...ledger].reverse().map((ev) => {
                const parsedDeltas = LedgerDeltaSchema.array().safeParse(
                  ev.deltasJson,
                );
                return (
                  <li
                    key={ev.seq}
                    className={`ledger-entry ${ev.rolledBack ? "is-rolled-back" : ""}`}
                  >
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        gap: "0.4rem",
                        alignItems: "center",
                      }}
                    >
                      <span>
                        <strong>#{String(ev.seq)}</strong> · Seat{" "}
                        {String(ev.actorSeatIndex + 1)} ·{" "}
                        <code>{ev.commandType}</code>
                      </span>
                      <span style={{ display: "inline-flex", gap: "0.3rem" }}>
                        {ev.undoBarrier === null ? null : (
                          <span className="badge badge-warn">
                            {ev.undoBarrier}
                          </span>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            uiStore.trigger.setReplaySeq({ seq: ev.seq });
                          }}
                        >
                          Preview
                        </button>
                      </span>
                    </div>
                    {parsedDeltas.success && parsedDeltas.data.length > 0 ? (
                      <ul
                        style={{
                          margin: "0.35rem 0 0",
                          paddingInlineStart: "1.1rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {parsedDeltas.data.map((d, idx) => (
                          <li key={idx}>
                            {d.description}
                            {d.hexId === undefined
                              ? ""
                              : ` (${formatHexShort(d.hexId)})`}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </LoadingBlock>
      </div>
    </dialog>
  );
}
