import type { ReportBars } from "#src/lib/reports/report-bars.ts";

/** Ranked rows: a name, a bar against the biggest, and the number. */
export function ReportBarList({ measure, bars }: ReportBars) {
  return (
    <div className="grid min-w-0 gap-3">
      <ol className="m-0 grid list-none gap-3 p-0" aria-label={measure}>
        {bars.map((bar) => (
          <li
            key={bar.name}
            className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_auto] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_4.5rem] sm:gap-4"
          >
            <span className="[overflow-wrap:anywhere]">{bar.name}</span>
            <span
              aria-hidden="true"
              className="h-2 overflow-hidden rounded-full bg-[var(--scout-surface-inset)]"
            >
              <i
                className="block h-full rounded-full bg-[color-mix(in_srgb,var(--scout-color-text-muted)_70%,var(--scout-surface-inset))]"
                style={{ width: `${String(bar.share * 100)}%` }}
              />
            </span>
            <b className="text-right tabular-nums">{bar.value}</b>
          </li>
        ))}
      </ol>
      <p className="m-0 text-sm text-scout-subtle">{measure}</p>
    </div>
  );
}
