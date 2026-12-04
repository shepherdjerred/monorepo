import {
  FigureStrip,
  type Figure,
  type RenderLinkProps,
} from "@shepherdjerred/console-ui";
import {
  findMetric,
  findSection,
  needsMeSignals,
} from "@shepherdjerred/ops-model/assemble.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import type {
  Section,
  SnapshotResponse,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { ExternalLinkIcon } from "lucide-react";
import { RouterLink } from "@shepherdjerred/console-client";

import { WAITING_PATH } from "./attention-filter.ts";
import { showAttentionPanel } from "./attention-panel.tsx";
import { severeFigure } from "./figures.tsx";
import {
  firingAlertSignals,
  firingAlertsHint,
  firingAlertsSeverity,
  waitingSeverity,
} from "./home-signals.ts";
import { formatValue } from "#shared/ops-format";

type Reading = { readonly text: string; readonly severity: Severity };

/**
 * A headline metric as Home shows it. A source that failed emits no metric,
 * which reads as "no data" rather than as zero.
 */
function reading(section: Section, metricId: string): Reading {
  const metric = section.metrics.find((entry) => entry.id === metricId);
  return metric === undefined
    ? { text: "—", severity: "unknown" }
    : {
        text: formatValue(metric.value, metric.unit),
        severity: metric.severity,
      };
}

/** Another app's URL, which opens in a new tab. */
function isExternal(href: string): boolean {
  return /^https?:/u.test(href);
}

/** Routes a figure's link in the app; another app's URL opens in a new tab. */
function renderGlanceLink(props: RenderLinkProps): React.JSX.Element {
  return isExternal(props.href) ? (
    <a
      href={props.href}
      className={props.className}
      target="_blank"
      rel="noreferrer"
    >
      {props.children}
    </a>
  ) : (
    <RouterLink
      href={props.href}
      className={props.className}
      onClick={props.href === WAITING_PATH ? showAttentionPanel : undefined}
    >
      {props.children}
    </RouterLink>
  );
}

/** One headline figure, linked to where the number is acted on. */
function stat(
  label: string,
  { text, severity }: Reading,
  hint: string,
  href: string,
): Figure {
  const value = isExternal(href) ? (
    <>
      {text}
      <ExternalLinkIcon className="figure-link-icon" aria-hidden="true" />
    </>
  ) : (
    text
  );
  return severeFigure(label, value, severity, { hint, href });
}

/**
 * The headline numbers Home leads with, as one figure strip. Each figure
 * states its severity as a glyph and word, and links to where the number is
 * acted on.
 */
export function GlanceTiles({
  snapshot,
}: {
  readonly snapshot: SnapshotResponse;
}): React.JSX.Element {
  const alerts = findSection(snapshot, "alerts");
  const firing = reading(alerts, METRIC_IDS.alertsFiring);
  const critical = reading(alerts, METRIC_IDS.alertsCritical);
  const houseMetric = findMetric(alerts, METRIC_IDS.houseChoresOpen);
  const needsMe = needsMeSignals(snapshot);
  const triage = reading(
    findSection(snapshot, "work"),
    METRIC_IDS.trackerTriage,
  );
  return (
    <FigureStrip
      layout="wrap"
      label="At a glance"
      renderLink={renderGlanceLink}
      figures={[
        stat(
          "Firing alerts",
          {
            text: firing.text,
            severity: firingAlertsSeverity(firing.severity, alerts),
          },
          firingAlertsHint(firingAlertSignals(alerts).length, critical.text),
          "/alerts",
        ),
        ...(houseMetric === undefined
          ? []
          : [
              stat(
                "House",
                {
                  text: formatValue(houseMetric.value, houseMetric.unit),
                  severity: "ok",
                },
                houseMetric.value === 0 ? "all caught up" : "home & pet care",
                "/house",
              ),
            ]),
        stat(
          "Waiting on you",
          { text: String(needsMe.length), severity: waitingSeverity(needsMe) },
          "Next action is yours",
          WAITING_PATH,
        ),
        stat("Tracker triage", triage, "Issues to triage", APP_HOSTS.tracker),
      ]}
    />
  );
}
