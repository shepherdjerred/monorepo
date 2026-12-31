import { ProgressRing } from "@scout-for-lol/design-system/art";
import type { RateAnswer } from "#src/lib/explore/explore-answer-card.ts";

/**
 * An answer that is a share of a whole: a ring for the one it is about, then a
 * bar each. The marks stay neutral, because the result does not say which row
 * is the reader; the counts beside them carry the same facts as text.
 */
export function ExploreRateCard(props: { answer: RateAnswer }) {
  const { answer } = props;
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4 sm:gap-6">
        <ProgressRing value={answer.ring.value} total={answer.ring.total} />
        <p className="min-w-0 font-display text-2xl leading-tight font-bold [overflow-wrap:anywhere] sm:text-3xl">
          {answer.headline}
        </p>
      </div>
      {answer.rows.length > 1 && (
        <ul className="space-y-3.5">
          {answer.rows.map((row) => (
            <li
              key={row.key}
              className="grid grid-cols-[6rem_minmax(0,1fr)_3rem] items-center gap-3 sm:grid-cols-[9.5rem_minmax(0,1fr)_3.5rem] sm:gap-4"
            >
              <span className="truncate" title={row.name}>
                {row.name}
              </span>
              <span
                aria-hidden="true"
                className="h-3 rounded-full bg-[color-mix(in_srgb,var(--scout-color-text)_72%,transparent)] forced-colors:bg-[CanvasText]"
                style={{ width: `${String(row.rate * 100)}%` }}
              />
              <span className="text-right font-semibold tabular-nums">
                {row.percent}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[0.9375rem] text-scout-subtle">{answer.games}</p>
    </div>
  );
}
