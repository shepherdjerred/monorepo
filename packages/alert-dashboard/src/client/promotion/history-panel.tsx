import { Button } from "@shepherdjerred/console-ui";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  PromotionHistoryResponseSchema,
  type PromotionOverview,
} from "@shepherdjerred/ops-model/promotion/model.ts";
import { trpcClient } from "#client/trpc.ts";
import { systemClock } from "#shared/time";
import { usePromotionTransport } from "./transport.tsx";
import { HistoryItem, time } from "./ui.tsx";

export function HistoryPanel({
  data,
  selected,
  onSelect,
}: {
  data: PromotionOverview;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const transport = usePromotionTransport();
  const [days, setDays] = useState("7"),
    [batchId, setBatchId] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const history = useQuery({
    queryKey: ["promotion-history", transport, selected, days, batchId, cursor],
    queryFn: async ({ signal }) => {
      const since =
        days === "all"
          ? undefined
          : systemClock
              .now()
              .subtract({ hours: Number(days) * 24 })
              .toString();
      if (transport === "trpc") {
        return trpcClient.promotion.history.query(
          {
            ...(selected === "" ? {} : { targetId: selected }),
            ...(batchId === "" ? {} : { batchId }),
            ...(cursor === null ? {} : { cursor }),
            ...(since === undefined ? {} : { since }),
          },
          { signal },
        );
      }
      const params = new URLSearchParams();
      if (selected) params.set("targetId", selected);
      if (batchId) params.set("batchId", batchId);
      if (cursor !== null) params.set("cursor", cursor);
      if (since !== undefined) params.set("since", since);
      const response = await fetch(`/api/v1/promotion/history?${params}`, {
        signal,
      });
      if (!response.ok) throw new Error("History could not be read.");
      return PromotionHistoryResponseSchema.parse(await response.json());
    },
    refetchInterval: 5000,
  });
  return (
    <>
      <div className="ui-toolbar p-filters">
        <label className="toolbar-field">
          <span className="toolbar-field-label">Source</span>
          <select
            aria-label="History source"
            value={selected}
            onChange={(e) => {
              onSelect(e.target.value);
              setCursor(null);
            }}
          >
            <option value="">All sources</option>
            {data.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="toolbar-field">
          <span className="toolbar-field-label">Range</span>
          <select
            aria-label="History range"
            value={days}
            onChange={(e) => {
              setDays(e.target.value);
              setCursor(null);
            }}
          >
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            <option value="all">All history</option>
          </select>
        </label>
        <label className="toolbar-field">
          <span className="toolbar-field-label">Run</span>
          <select
            aria-label="Run history"
            value={batchId}
            onChange={(e) => {
              setBatchId(e.target.value);
              setCursor(null);
            }}
          >
            <option value="">All runs and follow-ups</option>
            {data.batches.map((b) => (
              <option key={b.id} value={b.id}>
                {time(b.startedAt)} · {b.mode}
              </option>
            ))}
          </select>
        </label>
        {cursor !== null && (
          <Button
            onClick={() => {
              setCursor(null);
            }}
          >
            Newest records
          </Button>
        )}
      </div>
      {history.isPending && <p className="p-empty">Reading history…</p>}
      {history.isError && (
        <p role="alert" className="p-empty">
          {history.error.message}
        </p>
      )}
      <ol className="p-history-list">
        {history.data?.items.map((entry) => (
          <li key={entry.id}>
            <HistoryItem
              entry={entry}
              source={
                data.sources.find((s) => s.id === entry.targetId)?.name ??
                entry.targetId
              }
            />
          </li>
        ))}
      </ol>
      {history.data?.items.length === 0 && (
        <p className="p-empty">No history matches these filters.</p>
      )}
      {history.data?.nextCursor != null && (
        <div className="ui-section-foot">
          <Button
            onClick={() => {
              setCursor(history.data?.nextCursor ?? null);
            }}
          >
            Older records
          </Button>
        </div>
      )}
    </>
  );
}
