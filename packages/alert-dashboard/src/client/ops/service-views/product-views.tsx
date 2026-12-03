import { ButtonLink, Section } from "@shepherdjerred/console-ui";
import { Temporal } from "@js-temporal/polyfill";
import type {
  FlagsFlagSummary,
  FlagsNamespaceStatus,
} from "@shepherdjerred/ops-model/facets.ts";
import type { Metric } from "@shepherdjerred/ops-model/snapshot.ts";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import { ExternalLinkIcon } from "lucide-react";
import { useMemo, useState } from "react";

import {
  BugsinkServiceView,
  ScoutServiceView,
} from "./product-analytics-views.tsx";
import {
  GolinkServiceView,
  renderSimpleProductAppView,
} from "./product-app-views.tsx";
import {
  FacetSection,
  kpi,
  PresetGrid,
  txtCol,
} from "./product-view-helpers.tsx";
import { MetricStrip } from "#client/ops/ops-ui.tsx";
import {
  DataTable,
  StackedMeter,
  StatusMatrix,
  type DataTableColumn,
  type StatusMatrixCell,
} from "#client/visuals/index.ts";
import type { SeriesRange } from "#shared/ops-schema";
import "#styles/product.css";

function mapFlagsCell(status: FlagsNamespaceStatus): StatusMatrixCell {
  switch (status) {
    case "ok":
      return { status: "ok", label: "OK" };
    case "drift":
      return { status: "warning", label: "Drift" };
    case "missing":
      return { status: "missing", label: "Missing" };
    case "unknown":
      return { status: "warning", label: "Unavailable" };
  }
}

function isReviewOverdue(reviewBy: string): boolean {
  try {
    return (
      Temporal.PlainDate.compare(
        Temporal.PlainDate.from(reviewBy),
        Temporal.Now.plainDateISO(),
      ) < 0
    );
  } catch {
    return false;
  }
}

function enabledPill(enabled: boolean): React.JSX.Element {
  return (
    <span className="visual-pill" data-sev={enabled ? "ok" : undefined}>
      {enabled ? "✓ Enabled" : "— Off"}
    </span>
  );
}

const FLAGS_INVENTORY_COLUMNS: readonly DataTableColumn<FlagsFlagSummary>[] = [
  txtCol(
    "key",
    "Flag key",
    (f) => <span className="mono">{f.key}</span>,
    (f) => f.key,
  ),
  txtCol(
    "namespace",
    "Namespace",
    (f) => <span className="mono">{f.namespace}</span>,
    (f) => f.namespace,
  ),
  txtCol(
    "prod",
    "Prod",
    (f) => enabledPill(f.prodEnabled),
    (f) => (f.prodEnabled ? 1 : 0),
  ),
  txtCol(
    "beta",
    "Beta",
    (f) => enabledPill(f.betaEnabled),
    (f) => (f.betaEnabled ? 1 : 0),
  ),
  txtCol(
    "exception",
    "Default-off exception & review",
    (f) => {
      if (f.defaultOffReason === undefined && f.reviewBy === undefined) {
        return <span className="muted">—</span>;
      }
      const overdue = f.reviewBy !== undefined && isReviewOverdue(f.reviewBy);
      return (
        <div className="product-cell-stack">
          {f.defaultOffReason === undefined ? null : (
            <span className="product-cell-primary">{f.defaultOffReason}</span>
          )}
          {f.reviewBy === undefined ? null : (
            <span
              className="visual-pill"
              data-sev={overdue ? "error" : "warning"}
            >
              {overdue
                ? `✕ Overdue (${f.reviewBy})`
                : `! Review by ${f.reviewBy}`}
            </span>
          )}
        </div>
      );
    },
    (f) => f.reviewBy ?? f.defaultOffReason ?? null,
  ),
];

function matchesFlagState(
  flag: FlagsFlagSummary,
  stateFilter: string,
): boolean {
  switch (stateFilter) {
    case "prod-on":
      return flag.prodEnabled;
    case "beta-only":
      return !flag.prodEnabled && flag.betaEnabled;
    case "default-off":
      return !flag.prodEnabled || flag.defaultOffReason !== undefined;
    default:
      return true;
  }
}

function FlagsInventorySection(props: {
  readonly flags: readonly FlagsFlagSummary[];
  readonly namespaces: readonly string[];
}): React.JSX.Element {
  const [nsFilter, setNsFilter] = useState("all");
  const [stateFilter, setStateFilter] = useState("all");
  const filtered = useMemo(
    () =>
      props.flags.filter(
        (f) =>
          (nsFilter === "all" || f.namespace === nsFilter) &&
          matchesFlagState(f, stateFilter),
      ),
    [props.flags, nsFilter, stateFilter],
  );

  return (
    <DataTable
      caption="Managed feature flags inventory"
      hideCaption
      rows={filtered}
      rowKey={(f) => `${f.namespace}:${f.key}`}
      columns={FLAGS_INVENTORY_COLUMNS}
      defaultSort={{ key: "key", direction: "ascending" }}
      searchPlaceholder="Search flag key, namespace, or exception reason…"
      searchText={(f) => `${f.namespace} ${f.key} ${f.defaultOffReason ?? ""}`}
      filters={[
        {
          key: "state",
          label: "Rollout state",
          value: stateFilter,
          onChange: setStateFilter,
          options: [
            { value: "all", label: "All", count: props.flags.length },
            { value: "prod-on", label: "Prod on" },
            { value: "beta-only", label: "Beta only" },
            { value: "default-off", label: "Default-off" },
          ],
        },
        {
          key: "namespace",
          label: "Namespace",
          value: nsFilter,
          onChange: setNsFilter,
          options: [
            { value: "all", label: "All namespaces" },
            ...props.namespaces.map((ns) => ({ value: ns, label: ns })),
          ],
        },
      ]}
      initialCap={25}
      emptyMessage="No managed flags match the active filters."
    />
  );
}

function FlagsServiceView({
  range,
}: {
  readonly range: SeriesRange;
}): React.JSX.Element {
  return (
    <div className="product-scope product-service-stack">
      <FacetSection facetKey="flags" label="Flags">
        {(flags) => {
          const betaOnly = Math.max(
            0,
            flags.betaEnabledCount - flags.prodEnabledCount,
          );
          const offBoth = Math.max(
            0,
            flags.totalFlags -
              Math.max(flags.prodEnabledCount, flags.betaEnabledCount),
          );
          const kpis: readonly Metric[] = [
            kpi("flags.total", "Total flags", flags.totalFlags),
            kpi("flags.prod", "Prod enabled", flags.prodEnabledCount),
            kpi("flags.beta", "Beta enabled", flags.betaEnabledCount),
            kpi(
              "flags.exceptions",
              "Default-off exceptions",
              flags.defaultOffExceptionsCount,
              { severity: flags.defaultOffExceptionsCount > 0 ? "info" : "ok" },
            ),
            kpi(
              "flags.overdue",
              "Overdue exceptions",
              flags.overdueExceptionsCount,
              { severity: flags.overdueExceptionsCount > 0 ? "error" : "ok" },
            ),
          ];
          const nsNames = [
            ...new Set([
              ...flags.namespaces.map((n) => n.namespace),
              ...flags.flags.map((f) => f.namespace),
            ]),
          ];
          return (
            <>
              <MetricStrip metrics={kpis} />
              <div className="product-meter-card">
                <StackedMeter
                  label="Rollout mix across managed flags"
                  segments={[
                    {
                      key: "prod",
                      label: "Prod enabled",
                      value: flags.prodEnabledCount,
                      color: "var(--ui-sev-ok)",
                    },
                    {
                      key: "beta-only",
                      label: "Beta only",
                      value: betaOnly,
                      color: "var(--ui-sev-info)",
                    },
                    {
                      key: "off",
                      label: "Default-off",
                      value: offBoth,
                      color: "var(--ui-sev-warning)",
                    },
                  ]}
                />
              </div>
              <PresetGrid
                heading="Evaluation throughput"
                syncKey="flags"
                range={range}
                charts={[{ preset: "flags-evaluations" }]}
              />
              <Section title="Namespace prod / beta drift matrix">
                <StatusMatrix
                  caption="Flags namespace sync status across prod and beta"
                  hideCaption
                  rowHeaderLabel="Namespace"
                  columns={[
                    { key: "prod", label: "Prod" },
                    { key: "beta", label: "Beta" },
                  ]}
                  rows={flags.namespaces.map((ns) => ({
                    key: ns.namespace,
                    label: ns.name,
                    meta: `${ns.namespace} · ${String(ns.flagCount)} flags`,
                    cells: {
                      prod: mapFlagsCell(ns.prodStatus),
                      beta: mapFlagsCell(ns.betaStatus),
                    },
                  }))}
                />
              </Section>
              <Section title="Managed flags inventory">
                <FlagsInventorySection
                  flags={flags.flags}
                  namespaces={nsNames}
                />
              </Section>
            </>
          );
        }}
      </FacetSection>
    </div>
  );
}

/** Services that are themselves a console, by catalog id → `CONSOLE_LINKS` id. */
const SERVICE_CONSOLES: Readonly<Record<string, string>> = {
  golink: "golink",
  flags: "flags",
  "outbound-mail": "mail",
  errors: "errors",
};

/**
 * For a service that has its own console (Go link, Flags), a button for the
 * service view's header that opens it; `null` for every other service.
 */
export function ServiceConsoleLink({
  serviceId,
}: {
  readonly serviceId: string;
}): React.JSX.Element | null {
  const consoleId = SERVICE_CONSOLES[serviceId];
  if (consoleId === undefined) return null;
  const link = CONSOLE_LINKS.find((entry) => entry.id === consoleId);
  if (link === undefined) {
    throw new Error(
      `No console link "${consoleId}" for service "${serviceId}"`,
    );
  }
  return (
    <ButtonLink href={link.url} target="_blank" rel="noreferrer">
      Open in {link.label}
      <ExternalLinkIcon aria-hidden="true" />
    </ButtonLink>
  );
}

/** Renders rich Hub 2.0 product, error, flag, media, shortlink, mail, and Storm service views. */
export function renderProductServiceView(
  id: string,
  range: SeriesRange,
): React.JSX.Element | null {
  switch (id) {
    case "scout-for-lol":
      return <ScoutServiceView range={range} />;
    case "errors":
      return <BugsinkServiceView range={range} />;
    case "flags":
      return <FlagsServiceView range={range} />;
    case "golink":
      return <GolinkServiceView range={range} />;
    default:
      return renderSimpleProductAppView(id, range);
  }
}
