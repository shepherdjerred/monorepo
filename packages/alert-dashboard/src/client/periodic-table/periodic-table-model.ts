import { allSignals } from "@shepherdjerred/ops-model/assemble.ts";
import {
  SERVICE_CATALOG,
  type Service,
} from "@shepherdjerred/ops-model/catalog.ts";
import {
  severityRank,
  worstSeverity,
  type Severity,
} from "@shepherdjerred/ops-model/severity.ts";
import type {
  Link,
  Signal,
  SnapshotResponse,
} from "@shepherdjerred/ops-model/snapshot.ts";
import {
  argocdApplicationLink,
  grafanaDashboardLink,
  PLATFORM_SURFACES,
  SERVICE_CONSOLE_MAP,
} from "@shepherdjerred/ops-model/tool-links.ts";

import {
  PERIODIC_ELEMENT_SPECS,
  type PeriodicCategory,
  type PeriodicElementSpec,
} from "./periodic-table-specs.ts";

export type PeriodicElement = PeriodicElementSpec & {
  readonly service: Service;
  readonly severity: Severity;
  readonly signals: readonly Signal[];
  readonly summaryNote: string;
  readonly directLinks: readonly Link[];
};

export type PeriodicFilterState = {
  readonly query: string;
  readonly category: PeriodicCategory | "all";
  readonly severity: Severity | null;
};

export type ValleySegment = {
  readonly severity: Severity;
  readonly count: number;
  readonly word: string;
  readonly glyph: string;
  readonly symbols: readonly string[];
};

export const CATEGORY_LABELS: Readonly<Record<PeriodicCategory, string>> = {
  console: "Operator Console",
  product: "Personal & Product App",
  storm: "The Storm",
  platform: "Platform & Infra",
};

export const CATEGORY_FILTER_LABELS: Readonly<
  Record<PeriodicCategory, string>
> = {
  console: "Consoles",
  product: "Products",
  storm: "The Storm",
  platform: "Platform",
};

export const SEVERITY_META: Readonly<
  Record<
    Severity,
    {
      readonly glyph: string;
      readonly word: string;
      readonly short: string;
      readonly valleyWord: string;
    }
  >
> = {
  ok: { glyph: "●", word: "Healthy", short: "", valleyWord: "healthy" },
  info: { glyph: "◆", word: "Review", short: "REV", valleyWord: "review" },
  warning: { glyph: "▲", word: "Warning", short: "WARN", valleyWord: "warn" },
  error: { glyph: "✕", word: "Error", short: "ERR", valleyWord: "error" },
  unknown: {
    glyph: "?",
    word: "Unknown",
    short: "UNK",
    valleyWord: "unknown",
  },
};

/**
 * Maps logical periodic columns (1..13) to CSS grid tracks (1..15), skipping
 * the two 8px zone gutters at tracks 5 and 12.
 */
export function colToTrack(col: number): number {
  if (col <= 4) return col;
  if (col <= 10) return col + 1;
  return col + 2;
}

const CONSOLE_HOST_BY_SERVICE_ID = new Map<string, string>([
  ...PLATFORM_SURFACES.operatorConsoles.map((entry): [string, string] => [
    entry.serviceId,
    entry.host,
  ]),
  ...PLATFORM_SURFACES.personalApps.map((entry): [string, string] => [
    entry.serviceId,
    entry.host,
  ]),
]);

function deriveFallbackSpec(
  service: Service,
  index: number,
): PeriodicElementSpec {
  const parts = service.id.split("-").filter((part) => part.length > 0);
  const first = parts[0]?.[0] ?? "S";
  const second = parts[1]?.[0] ?? parts[0]?.[1] ?? "x";
  const symbol = `${first.toUpperCase()}${second.toLowerCase()}`;
  const category: PeriodicCategory =
    service.id in SERVICE_CONSOLE_MAP
      ? "console"
      : service.kind === "platform"
        ? "platform"
        : "product";
  return {
    atomicNumber: 50 + index,
    symbol,
    shortName: service.title.slice(0, 13),
    category,
    placement: {
      kind: "detached",
      detachedRow: 2,
      col: 8 + (index % 3),
    },
    toolkitCommand: `toolkit ops inspect ${service.id}`,
  };
}

function buildDirectLinks(
  service: Service,
  spec: PeriodicElementSpec,
): readonly Link[] {
  const links: Link[] = [];
  const consoleUrl =
    CONSOLE_HOST_BY_SERVICE_ID.get(service.id) ?? spec.externalUrl;
  if (consoleUrl !== undefined && service.id !== "ops-dashboard") {
    links.push({
      kind: "native",
      label:
        spec.category === "console"
          ? `Open ${spec.shortName} console`
          : `Open ${spec.shortName}`,
      url: consoleUrl,
    });
  }
  const firstArgo = service.argoApps[0];
  if (firstArgo !== undefined) {
    links.push(argocdApplicationLink(firstArgo));
  }
  const firstGrafana = service.grafanaDashboards[0];
  if (firstGrafana !== undefined) {
    links.push(grafanaDashboardLink(firstGrafana));
  }
  return links;
}

function buildSummaryNote(
  service: Service,
  signals: readonly Signal[],
  hasSnapshot: boolean,
): string {
  if (!hasSnapshot) {
    return "Waiting for latest ops snapshot.";
  }
  const topSignal = signals[0];
  if (topSignal !== undefined) {
    return topSignal.title;
  }
  const parts: string[] = [];
  if (service.argoApps.length > 0) {
    parts.push(
      `${String(service.argoApps.length)} ArgoCD app${service.argoApps.length === 1 ? "" : "s"}`,
    );
  }
  if (service.namespaces.length > 0) {
    parts.push(
      `${String(service.namespaces.length)} namespace${service.namespaces.length === 1 ? "" : "s"}`,
    );
  }
  return parts.length > 0
    ? `Reporting cleanly · ${parts.join(" · ")}`
    : "Reporting cleanly via GitOps";
}

function compareSignalsBySeverity(a: Signal, b: Signal): number {
  const rankDiff = severityRank(b.severity) - severityRank(a.severity);
  if (rankDiff !== 0) return rankDiff;
  return a.title.localeCompare(b.title);
}

/**
 * Joins every service in `SERVICE_CATALOG` with its periodic-table geometry
 * and live snapshot signals.
 */
export function buildPeriodicElements(
  snapshot: SnapshotResponse | undefined,
  catalogServices: readonly Service[] = SERVICE_CATALOG.services,
): readonly PeriodicElement[] {
  const signalsByService = new Map<string, Signal[]>();
  if (snapshot !== undefined) {
    for (const signal of allSignals(snapshot)) {
      if (signal.service === undefined) continue;
      const list = signalsByService.get(signal.service);
      if (list === undefined) {
        signalsByService.set(signal.service, [signal]);
      } else {
        list.push(signal);
      }
    }
  }

  let fallbackIndex = 0;
  const elements = catalogServices.map((service): PeriodicElement => {
    const spec =
      PERIODIC_ELEMENT_SPECS[service.id] ??
      deriveFallbackSpec(service, fallbackIndex++);
    const ownSignals = (signalsByService.get(service.id) ?? []).toSorted(
      compareSignalsBySeverity,
    );
    const severity: Severity =
      snapshot === undefined
        ? "unknown"
        : worstSeverity(ownSignals.map((signal) => signal.severity));
    return {
      ...spec,
      service,
      severity,
      signals: ownSignals,
      summaryNote: buildSummaryNote(
        service,
        ownSignals,
        snapshot !== undefined,
      ),
      directLinks: buildDirectLinks(service, spec),
    };
  });

  return elements.toSorted((a, b) => a.atomicNumber - b.atomicNumber);
}

export function elementMatchesFilter(
  element: PeriodicElement,
  filter: PeriodicFilterState,
): boolean {
  if (filter.category !== "all" && element.category !== filter.category) {
    return false;
  }
  if (filter.severity !== null && element.severity !== filter.severity) {
    return false;
  }
  const needle = filter.query.trim().toLowerCase();
  if (needle.length === 0) return true;
  const haystack = [
    element.symbol,
    element.shortName,
    element.service.title,
    element.service.id,
    element.service.package ?? "",
    ...element.service.aliases,
    ...element.service.namespaces,
    ...element.service.argoApps,
    ...element.signals.map((signal) => signal.title),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

const VALLEY_ORDER: readonly Severity[] = [
  "ok",
  "error",
  "warning",
  "info",
  "unknown",
];

/** Builds the clickable valley summary strip counts and sample symbols. */
export function buildValleySegments(
  elements: readonly PeriodicElement[],
): readonly ValleySegment[] {
  const bySeverity = new Map<Severity, PeriodicElement[]>();
  for (const severity of VALLEY_ORDER) {
    bySeverity.set(severity, []);
  }
  for (const element of elements) {
    bySeverity.get(element.severity)?.push(element);
  }

  return VALLEY_ORDER.filter(
    (severity) =>
      severity !== "unknown" || (bySeverity.get("unknown")?.length ?? 0) > 0,
  ).map((severity): ValleySegment => {
    const matched = bySeverity.get(severity) ?? [];
    const meta = SEVERITY_META[severity];
    return {
      severity,
      count: matched.length,
      word: meta.valleyWord,
      glyph: meta.glyph,
      symbols:
        severity === "ok" ? [] : matched.slice(0, 3).map((item) => item.symbol),
    };
  });
}

export function categoryCounts(
  elements: readonly PeriodicElement[],
): Readonly<Record<PeriodicCategory | "all", number>> {
  const counts: Record<PeriodicCategory | "all", number> = {
    all: elements.length,
    console: 0,
    product: 0,
    storm: 0,
    platform: 0,
  };
  for (const element of elements) {
    counts[element.category] += 1;
  }
  return counts;
}
