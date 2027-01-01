import type { ReactNode } from "react";
import { formatDurationSeconds } from "@scout-for-lol/data";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import type { ConfirmationCardState } from "#src/lib/explore/explore-intent-cards.ts";
import type { FactRow } from "#src/lib/explore/explore-intent-facts.ts";

/**
 * The card for something Scout prepared and the reader may start: what it is
 * called, where it stands, what it would do, and one way to say yes.
 *
 * Presentational only. The state arrives decided, from
 * `confirmationCardState`, where it is tested without a renderer.
 */
export function IntentPanel(props: {
  readonly state: ConfirmationCardState | "draft" | "past";
  readonly title: string;
  /** Where it stands: "Not started", "Created", "Draft". */
  readonly status: string;
  /** Time left to confirm, shown only while that is possible. */
  readonly expiresInMs?: number;
  readonly children: ReactNode;
}) {
  const waiting = props.state === "pending" || props.state === "confirming";
  return (
    <Panel asChild className="neutral-lines !px-5 !py-6 sm:!px-7">
      <section
        aria-label={props.title}
        // The state is in the markup so a rendering can be asserted without
        // reaching for wording.
        data-confirmation-state={props.state}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 className="min-w-0 font-display text-2xl leading-tight font-bold [overflow-wrap:anywhere]">
              {props.title}
            </h3>
            <p className="text-[0.9375rem] text-scout-subtle">
              {props.status}
              {waiting && props.expiresInMs !== undefined && (
                // A remaining duration, not a time of day, so not <time>.
                <span className="tabular-nums">
                  {" · "}
                  {formatDurationSeconds(
                    Math.max(0, Math.floor(props.expiresInMs / 1000)),
                  )}{" "}
                  left
                </span>
              )}
            </p>
          </div>
          {props.children}
        </div>
      </section>
    </Panel>
  );
}

/** Short facts, label then value. */
export function IntentFactList(props: { readonly rows: readonly FactRow[] }) {
  if (props.rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2.5">
      {props.rows.map((row) => (
        <div key={row.label} className="col-span-2 grid grid-cols-subgrid">
          <dt className="text-scout-subtle">{row.label}</dt>
          <dd className="font-semibold [overflow-wrap:anywhere] whitespace-pre-wrap">
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What happened, or what went wrong. */
export function IntentMessage(props: {
  readonly children: ReactNode;
  readonly failed?: boolean;
}) {
  return props.failed === true ? (
    <p role="alert" className="text-scout-loss">
      {props.children}
    </p>
  ) : (
    <p role="status">{props.children}</p>
  );
}
