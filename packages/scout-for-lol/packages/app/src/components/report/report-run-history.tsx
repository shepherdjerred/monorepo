import type { ReportId, VisualizationSnapshot } from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { ReportBarList } from "#src/components/report/report-bar-list.tsx";
import { ChartImage } from "#src/components/scoutql/chart-image.tsx";
import { InteractiveVisualization } from "#src/components/scoutql/interactive-visualization.tsx";
import { relativeTime } from "#src/components/match-story/match-model.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import { dayOf } from "#src/lib/competitions/when.ts";
import { reportBars } from "#src/lib/reports/report-bars.ts";
import { runNote, runTrouble } from "#src/lib/reports/report-words.ts";

type Run = {
  id: number;
  trigger: string;
  status: string;
  deliveryState: string;
  deliveryError: string | null;
  startedAt: Date | string;
  durationMs: number | null;
  rowsReturned: number;
  rowsScanned: number;
  errorMessage: string | null;
  renderedContent: string | null;
  hasImage: boolean;
  visualization: VisualizationSnapshot | null;
  querySnapshot: string | null;
};

/** How many earlier runs show before "See all". */
const PREVIEW = 3;

type HistoryProps = {
  reportId: ReportId;
  runs: Run[];
  /** "#match-reports", for saying where a post did not arrive. */
  channel: string;
  /** Shows each run's raw states, timing and query. */
  debug: boolean;
};

/** "Yesterday", when it opens a line. */
function capitalised(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The latest run in full, then the ones before it, folded. */
export function ReportRunHistory(props: HistoryProps) {
  const [latest, ...earlier] = props.runs;
  const latestId = useId();
  const earlierId = useId();
  const [all, setAll] = useState(false);
  const [nowMs] = useState(() => Date.now());
  return (
    <div className="grid min-w-0 content-start gap-6">
      <Panel asChild>
        <section aria-labelledby={latestId} className="grid min-w-0 gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id={latestId} className={SECTION_HEADING}>
              Latest
            </h2>
            {latest === undefined ? null : (
              <span className="text-scout-subtle">
                {capitalised(
                  relativeTime(new Date(latest.startedAt).getTime(), nowMs),
                )}
              </span>
            )}
          </div>
          {latest === undefined ? (
            <p className="m-0 text-scout-subtle">Not posted yet.</p>
          ) : (
            <RunBody {...props} run={latest} />
          )}
        </section>
      </Panel>
      {earlier.length === 0 ? null : (
        <Panel asChild>
          <section aria-labelledby={earlierId} className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id={earlierId} className={SECTION_HEADING}>
                Before that
              </h2>
              {!all && earlier.length > PREVIEW ? (
                <Chip
                  variant="ghost"
                  onClick={() => {
                    setAll(true);
                  }}
                >
                  See all
                </Chip>
              ) : null}
            </div>
            <ul className="m-0 list-none divide-y divide-[color-mix(in_srgb,var(--scout-color-text)_9%,transparent)] p-0">
              {(all ? earlier : earlier.slice(0, PREVIEW)).map((run) => (
                <li key={run.id}>
                  <EarlierRun {...props} run={run} nowMs={nowMs} />
                </li>
              ))}
            </ul>
          </section>
        </Panel>
      )}
    </div>
  );
}

/** One earlier run as a plain row that opens. */
function EarlierRun(props: HistoryProps & { run: Run; nowMs: number }) {
  const [open, setOpen] = useState(false);
  const day = dayOf(props.run.startedAt, browserTimezone(), props.nowMs);
  return (
    <details
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 py-2 [&::-webkit-details-marker]:hidden">
        <b>{capitalised(day)}</b>
        <span className="ml-auto text-sm text-scout-subtle">
          {runNote(props.run)}
        </span>
        <ChevronDown
          aria-hidden="true"
          size={18}
          className={open ? "shrink-0 rotate-180" : "shrink-0"}
        />
      </summary>
      {open ? (
        <div className="pb-3">
          <RunBody {...props} />
        </div>
      ) : null}
    </details>
  );
}

/** What one run posted, and the one thing that went wrong with it. */
function RunBody(props: HistoryProps & { run: Run }) {
  const { run, debug } = props;
  const trouble = runTrouble(run, props.channel);
  const bars =
    run.status === "SUCCESS" ? reportBars(run.visualization) : undefined;
  return (
    <div className="grid min-w-0 gap-3">
      {trouble === undefined ? null : (
        <p className="m-0 text-scout-danger [overflow-wrap:anywhere]">
          {trouble}
        </p>
      )}
      {bars === undefined ? (
        <>
          <RunVisualization reportId={props.reportId} run={run} />
          {run.renderedContent === null ? null : (
            <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {run.renderedContent}
            </p>
          )}
        </>
      ) : (
        <>
          <ReportBarList {...bars} />
          <EveryColumn run={run} />
        </>
      )}
      {debug ? <RunDebug run={run} /> : null}
    </div>
  );
}

/** The bars draw one column, so a run with more keeps its full result. */
function EveryColumn({ run }: { run: Run }) {
  const columns = run.visualization?.series.length ?? 0;
  if (columns < 2 || run.renderedContent === null) return null;
  return (
    <Fold summary="Every column">
      <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {run.renderedContent}
      </p>
    </Fold>
  );
}

function RunDebug({ run }: { run: Run }) {
  return (
    <>
      <p className="m-0 text-sm text-scout-subtle">
        {[
          run.status,
          run.deliveryState,
          run.trigger,
          ...(run.durationMs === null
            ? []
            : [`${run.durationMs.toString()} ms`]),
          `${run.rowsReturned.toString()} rows`,
        ].join(" · ")}
      </p>
      {run.querySnapshot === null ? null : (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-scout-subtle">
            Query used
          </summary>
          <pre className="mb-0 max-h-[360px] overflow-auto rounded-2xl bg-scout-hover p-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {run.querySnapshot}
          </pre>
        </details>
      )}
    </>
  );
}

function RunVisualization(props: { reportId: ReportId; run: Run }) {
  const { run } = props;
  if (run.visualization !== null) {
    const textKind =
      run.visualization.kind === "TABLE" ||
      run.visualization.kind === "LIST" ||
      run.visualization.kind === "LEADERBOARD";
    return textKind && !run.visualization.display.sparkline ? null : (
      <InteractiveVisualization snapshot={run.visualization} />
    );
  }
  return run.hasImage ? (
    <ChartImage
      src={`/api/report/${props.reportId.toString()}/runs/${run.id.toString()}.png`}
      alt="Report chart"
    />
  ) : null;
}
