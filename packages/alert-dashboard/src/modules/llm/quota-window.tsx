import { Meter } from "@shepherdjerred/console-ui";

import {
  formatPercent,
  formatResetCountdown,
  quotaWindowHasReset,
} from "./presentation.ts";
import type { QuotaWindow } from "./schema.ts";

function QuotaWindowReading({
  quota,
  nowMs,
}: {
  readonly quota: QuotaWindow;
  readonly nowMs: number;
}): React.JSX.Element {
  const stale = quotaWindowHasReset(quota, nowMs);
  const usage = quota.used_percent;
  return (
    <div className="llm-quota-window">
      {stale || usage === null ? (
        <div className="llm-quota-window-head">
          <span>{quota.window_label}</span>
          <span className="llm-muted">
            {stale && usage !== null
              ? `Stale · last read ${formatPercent(usage)}`
              : stale
                ? "Stale · awaiting refresh"
                : "Usage unavailable"}
          </span>
        </div>
      ) : (
        <Meter
          block
          label={quota.window_label}
          value={usage}
          max={100}
          text={formatPercent(usage)}
          detail={
            quota.resets_at === null
              ? "Reset time unavailable"
              : `Resets ${formatResetCountdown(quota.resets_at, nowMs)}`
          }
        />
      )}
    </div>
  );
}

export function QuotaWindows({
  windows,
  nowMs,
}: {
  readonly windows: readonly QuotaWindow[];
  readonly nowMs: number;
}): React.JSX.Element {
  return (
    <div className="llm-quota-windows">
      {windows.length === 0 && (
        <span className="llm-muted">No quota windows reported.</span>
      )}
      {windows.map((window) => (
        <QuotaWindowReading
          key={window.window_id}
          quota={window}
          nowMs={nowMs}
        />
      ))}
    </div>
  );
}
