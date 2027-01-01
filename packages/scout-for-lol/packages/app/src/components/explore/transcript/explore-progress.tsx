import { useState } from "react";
import type { ExploreTraceEntry } from "@scout-for-lol/data";
import { useNow } from "#src/hooks/use-now.ts";
import { progressLines } from "#src/lib/explore/explore-progress.ts";
import { formatDuration } from "#src/lib/format/format-duration.ts";

/** What the turn has done, and the one thing it is doing now. */
export function ExploreProgress(props: {
  readonly trace: readonly ExploreTraceEntry[];
  readonly activity: string | null;
  /** The activity is about a deliberate stop, and is shown as written. */
  readonly stopping: boolean;
}) {
  if (props.stopping)
    return props.activity === null ? null : (
      <NowLine key={props.activity} text={props.activity} />
    );
  return (
    <ul className="space-y-2.5" aria-label="Progress">
      {progressLines(props.trace, props.activity).map((line) => (
        <li key={line.text}>
          {line.state === "now" ? (
            <NowLine text={line.text} />
          ) : (
            <span className="flex items-center gap-3 font-semibold">
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full bg-scout-subtle"
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {line.text}
              </span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The step in hand, with how long it has been going: a wait that never changes
 * reads as a hang. The clock starts when the line appears, and each step is its
 * own line, so it times this step and not the turn.
 */
function NowLine(props: { readonly text: string }) {
  const now = useNow(100);
  const [startedAt] = useState(now);
  const elapsedMs = Math.max(0, now - startedAt);
  return (
    <span className="flex items-center gap-3 text-scout-subtle">
      <span
        aria-hidden="true"
        className="size-2.5 shrink-0 rounded-full border-2 border-current"
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{props.text}</span>
      {elapsedMs >= ELAPSED_VISIBLE_AFTER_MS && (
        // Hidden from the live region this sits inside: it changes every
        // 100 ms, and announcing every tick would talk over the answer.
        <span aria-hidden="true" className="text-sm tabular-nums">
          {formatDuration(elapsedMs)}
        </span>
      )}
    </span>
  );
}

/** Below this the counter flickers in and out for every quick step. */
const ELAPSED_VISIBLE_AFTER_MS = 1000;
