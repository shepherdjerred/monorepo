import {
  ButtonLink,
  DataTable,
  Section,
  StackedMeter,
  StatusMatrix,
  type StatusMatrixCell,
  buildCrossOriginHref,
} from "@shepherdjerred/console-ui";
import type {
  FlagsFlagSummary,
  FlagsNamespaceStatus,
} from "@shepherdjerred/ops-model/facets.ts";
import type { Metric } from "@shepherdjerred/ops-model/snapshot.ts";
import {
  CONSOLE_LINKS,
  SERVICE_CONSOLE_MAP,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { ExternalLinkIcon } from "lucide-react";
import { useMemo, useState } from "react";

import {
  FLAGS_INVENTORY_COLUMNS,
  matchesFlagState,
} from "./flags-inventory-columns.tsx";
import {
  BugsinkServiceView,
  ScoutServiceView,
} from "./product-analytics-views.tsx";
import {
  GolinkServiceView,
  renderSimpleProductAppView,
} from "./product-app-views.tsx";
import { FacetSection, kpi, PresetGrid } from "./product-view-helpers.tsx";
import { MetricStrip } from "#client/ops/ops-ui.tsx";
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
      searchPlaceholder="Search flag key, namespace, status, issue, or reason…"
      searchText={(f) =>
        `${f.namespace} ${f.key} ${f.exceptionStatus ?? ""} ${f.issue ?? ""} ${f.whereToTest ?? ""} ${f.defaultOffReason ?? ""}`
      }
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
            { value: "product_review", label: "Product review" },
            { value: "implementing", label: "Implementing" },
            { value: "rollout_gated", label: "Rollout gated" },
            { value: "beta_only", label: "Beta-only exception" },
            { value: "parked", label: "Parked" },
            { value: "entitlement", label: "Entitlement" },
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
          const productReviewCount = flags.productReviewCount ?? 0;
          const implementingCount = flags.implementingCount ?? 0;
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
            kpi("flags.productReview", "Product review", productReviewCount, {
              severity: productReviewCount > 0 ? "info" : "ok",
            }),
            kpi("flags.implementing", "Implementing", implementingCount),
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
                  block
                  label="Rollout mix across managed flags"
                  segments={[
                    {
                      key: "prod",
                      label: "Prod enabled",
                      value: flags.prodEnabledCount,
                      severity: "ok",
                    },
                    {
                      key: "beta-only",
                      label: "Beta only",
                      value: betaOnly,
                      severity: "info",
                    },
                    {
                      key: "off",
                      label: "Default-off",
                      value: offBoth,
                      severity: "warning",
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

/**
 * For a service that has its own console (derived from `PLATFORM_SURFACES` via
 * `SERVICE_CONSOLE_MAP`), a button for the service view's header that opens it
 * with `?from=hub&returnTo=/services/<id>`; `null` for every other service.
 */
export function ServiceConsoleLink({
  serviceId,
}: {
  readonly serviceId: string;
}): React.JSX.Element | null {
  const consoleId = SERVICE_CONSOLE_MAP[serviceId];
  if (consoleId === undefined || consoleId === "hub") return null;
  const link = CONSOLE_LINKS.find((entry) => entry.id === consoleId);
  if (link === undefined) {
    throw new Error(
      `No console link "${consoleId}" for service "${serviceId}"`,
    );
  }
  const href = buildCrossOriginHref({
    targetHost: link.url,
    fromAppId: "hub",
    returnTo: `/services/${encodeURIComponent(serviceId)}`,
  });
  return (
    <ButtonLink href={href}>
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
