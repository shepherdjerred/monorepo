import { useId, useState, type ReactNode } from "react";
import { BrickWall, Hand, Pickaxe } from "lucide-react";
import type {
  NewPlayerJourney,
  NewPlayerJourneyBasis,
  NewPlayerJourneyDistribution,
  NewPlayerJourneyStep,
  NewPlayerJourneyWindow,
  NewPlayerJourneyWindowKey,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import {
  formatCalendarDayLabel,
  formatCount,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import {
  KpiCard,
  ProgressBar,
} from "@shepherdjerred/storm-stats/client/views/domains/domain-shared.tsx";

const WINDOW_LABELS: Readonly<Record<NewPlayerJourneyWindowKey, string>> = {
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  all: "All time",
};

const PACIFIC_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  year: "numeric",
});

function formatTrackedSince(iso: string): string {
  return PACIFIC_DAY.format(new Date(iso));
}

/** Row note for "Left Spawn", whose denominator is the tracked players. */
function trackingNote(trackedSince: string | null): string {
  return trackedSince === null
    ? "Not tracked yet"
    : `Joined since tracking began ${formatTrackedSince(trackedSince)}`;
}

const BASIS_FOOTNOTES: Readonly<
  Partial<Record<NewPlayerJourneyBasis, (eligible: string) => string>>
> = {
  vanillaStats: (n) => `Block milestones count the ${n} with vanilla stats.`,
  resources: (n) => `Resource milestones count the ${n} with resource stats.`,
  worldExtras: (n) => `“Set a home” counts the ${n} with world data.`,
  gameplay: (n) => `“Joined a town” counts the ${n} with a gameplay snapshot.`,
};

/** One sentence per data-backed denominator that differs from the cohort. */
function eligibilityFootnotes(cohort: NewPlayerJourneyWindow): string[] {
  const notes = new Map<NewPlayerJourneyBasis, string>();
  for (const step of cohort.steps) {
    const describe = BASIS_FOOTNOTES[step.basis];
    if (
      describe !== undefined &&
      step.eligible !== cohort.cohortSize &&
      !notes.has(step.basis)
    ) {
      notes.set(step.basis, describe(formatCount(step.eligible, "player")));
    }
  }
  return [...notes.values()];
}

function formatQuantity(value: number): string {
  return formatInt(Math.round(value));
}

function DistributionCard({
  label,
  icon,
  stats,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly stats: NewPlayerJourneyDistribution;
}) {
  return (
    <KpiCard
      label={`Median ${label}`}
      icon={icon}
      value={stats.players === 0 ? "—" : formatQuantity(stats.median)}
      detail={
        stats.players === 0 ? (
          "No players with stats yet"
        ) : (
          <>
            p75 <strong>{formatQuantity(stats.p75)}</strong> ·{" "}
            {formatCount(stats.players, "player")}
          </>
        )
      }
    />
  );
}

function JourneyStepRow({
  step,
  trackedSince,
}: {
  readonly step: NewPlayerJourneyStep;
  readonly trackedSince: string | null;
}) {
  const note =
    step.basis === "journeyTracking" ? trackingNote(trackedSince) : null;
  return (
    <tr>
      <th scope="row">
        <span className="journey-step-label">{step.label}</span>
        {note === null ? null : (
          <span className="journey-step-note">{note}</span>
        )}
      </th>
      <td data-label="Reached" className="journey-reach-cell">
        <span className="journey-reach">
          <ProgressBar ratio={step.percent / 100} />
          <span className="journey-reach-value">
            {step.eligible === 0 ? "—" : formatPercent(step.percent, 0)}
          </span>
        </span>
      </td>
      <td data-label="Players" className="num-col">
        <span>
          <strong>{formatInt(step.reached)}</strong>{" "}
          <span className="panel-subtitle">of {formatInt(step.eligible)}</span>
        </span>
      </td>
    </tr>
  );
}

function JourneyWindowContent({
  cohort,
  trackedSince,
}: {
  readonly cohort: NewPlayerJourneyWindow;
  readonly trackedSince: string | null;
}) {
  const scope =
    cohort.sinceDay === null
      ? "all time"
      : `since ${formatCalendarDayLabel(cohort.sinceDay)}`;
  const footnotes = eligibilityFootnotes(cohort);
  if (cohort.cohortSize === 0) {
    return (
      <p className="panel-subtitle">No new players first joined {scope}.</p>
    );
  }
  return (
    <div className="stack-lg">
      <p className="panel-subtitle journey-cohort-summary">
        <strong>{formatCount(cohort.cohortSize, "new player")}</strong> first
        joined {scope}. Each bar shows who ever reached the milestone, in any
        order.
      </p>
      <div className="kpi-grid">
        <DistributionCard
          label="Blocks Mined"
          icon={<Pickaxe size={16} aria-hidden="true" />}
          stats={cohort.blocksMined}
        />
        <DistributionCard
          label="Blocks Placed"
          icon={<BrickWall size={16} aria-hidden="true" />}
          stats={cohort.blocksPlaced}
        />
        <DistributionCard
          label="Interactions"
          icon={<Hand size={16} aria-hidden="true" />}
          stats={cohort.interactions}
        />
      </div>
      <ResponsiveTable
        caption={`New-player milestones reached (${WINDOW_LABELS[cohort.window].toLowerCase()})`}
      >
        <thead>
          <tr>
            <th scope="col">Milestone</th>
            <th scope="col">Reached</th>
            <th scope="col" className="num-col">
              Players
            </th>
          </tr>
        </thead>
        <tbody>
          {cohort.steps.map((step) => (
            <JourneyStepRow
              key={step.key}
              step={step}
              trackedSince={trackedSince}
            />
          ))}
        </tbody>
      </ResponsiveTable>
      {footnotes.length === 0 ? null : (
        <p className="panel-subtitle journey-footnote">{footnotes.join(" ")}</p>
      )}
    </div>
  );
}

export function NewPlayerJourneyPanel({
  journey,
}: {
  readonly journey: NewPlayerJourney;
}) {
  const [selected, setSelected] = useState<NewPlayerJourneyWindowKey>("30d");
  const headingId = useId();
  const active =
    journey.windows.find((entry) => entry.window === selected) ??
    journey.windows[0];

  return (
    <section className="panel" aria-labelledby={headingId}>
      <div className="panel-header">
        <h2 id={headingId}>New Player Journey</h2>
        <span className="panel-subtitle">
          Milestones reached by players grouped by first session
        </span>
      </div>
      <div
        className="window-switcher journey-window-switcher"
        role="group"
        aria-label="New player journey cohort window"
      >
        {journey.windows.map((entry) => (
          <button
            key={entry.window}
            type="button"
            className="window-switcher-btn"
            aria-pressed={entry.window === active?.window}
            onClick={() => {
              setSelected(entry.window);
            }}
          >
            {WINDOW_LABELS[entry.window]}
          </button>
        ))}
      </div>
      {active === undefined ? (
        <p className="panel-subtitle">No journey data yet.</p>
      ) : (
        <JourneyWindowContent
          cohort={active}
          trackedSince={journey.journeyTrackedSince}
        />
      )}
    </section>
  );
}
