import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { snapshotQuery } from "#client/ops/ops-api.ts";
import { ElementInspectorSheet } from "./element-inspector-sheet.tsx";
import { PeriodicToolbar, PeriodicValley } from "./periodic-table-controls.tsx";
import {
  buildPeriodicElements,
  buildValleySegments,
  CATEGORY_LABELS,
  categoryCounts,
  colToTrack,
  elementMatchesFilter,
  SEVERITY_META,
  type PeriodicElement,
  type PeriodicFilterState,
} from "./periodic-table-model.ts";
import type { PeriodicCategory } from "./periodic-table-specs.ts";

function PeriodicTile({
  element,
  dimmed,
  selected,
  onSelect,
}: {
  readonly element: PeriodicElement;
  readonly dimmed: boolean;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
}): React.JSX.Element {
  const meta = SEVERITY_META[element.severity];
  const track = colToTrack(element.placement.col);
  const row =
    element.placement.kind === "main"
      ? element.placement.row
      : element.placement.detachedRow;

  return (
    <button
      type="button"
      className="pt-tile"
      data-cat={element.category}
      data-sev={element.severity}
      data-dim={dimmed ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      aria-pressed={selected}
      style={{
        gridColumn: String(track),
        gridRow: String(row),
      }}
      onClick={() => {
        onSelect(element.service.id);
      }}
    >
      <span className="pt-tile-top">
        <span className="pt-tile-num mono" aria-hidden="true">
          {element.atomicNumber}
        </span>
        <span
          className="pt-tile-status mono"
          data-sev={element.severity}
          aria-hidden="true"
        >
          {meta.short.length > 0 ? `${meta.glyph} ${meta.short}` : meta.glyph}
        </span>
      </span>
      <span className="pt-tile-sym mono">{element.symbol}</span>{" "}
      <span className="pt-tile-name">{element.shortName}</span>
      <span className="ui-sr-only">
        {element.service.title === element.shortName
          ? ` — ${meta.word}`
          : ` (${element.service.title}) — ${meta.word}`}
      </span>
    </button>
  );
}

function PeriodicTileList({
  elements,
  hasFilter,
  matchSet,
  selectedId,
  onSelect,
}: {
  readonly elements: readonly PeriodicElement[];
  readonly hasFilter: boolean;
  readonly matchSet: ReadonlySet<string>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}): React.JSX.Element {
  return (
    <>
      {elements.map((element) => (
        <PeriodicTile
          key={element.service.id}
          element={element}
          dimmed={hasFilter && !matchSet.has(element.service.id)}
          selected={selectedId === element.service.id}
          onSelect={onSelect}
        />
      ))}
    </>
  );
}

/**
 * Hub's Concept A v2 Homelab Periodic Table: renders all real services from
 * `@shepherdjerred/ops-model` in a uniform 13-column 3-block periodic geometry
 * (`4 | 6 | 3`) with detached `Data Layers` and `Cluster Baselines` rows, a
 * clickable hairline fleet health strip in the upper valley, and a flat-hairline
 * right-edge Element Inspector `Sheet` with copyable `$ toolkit` command.
 */
export function PeriodicTableSection(): React.JSX.Element {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PeriodicCategory | "all">("all");
  const [severity, setSeverity] = useState<Severity | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: snapshot } = useQuery(snapshotQuery());

  const elements = useMemo(() => buildPeriodicElements(snapshot), [snapshot]);
  const counts = useMemo(() => categoryCounts(elements), [elements]);
  const valleySegments = useMemo(
    () => buildValleySegments(elements),
    [elements],
  );

  const hasFilter =
    category !== "all" || severity !== null || query.trim().length > 0;

  const matchSet = useMemo(() => {
    const filterState: PeriodicFilterState = { query, category, severity };
    const ids = new Set<string>();
    for (const element of elements) {
      if (elementMatchesFilter(element, filterState)) {
        ids.add(element.service.id);
      }
    }
    return ids;
  }, [elements, query, category, severity]);

  const mainElements = useMemo(
    () => elements.filter((item) => item.placement.kind === "main"),
    [elements],
  );
  const detachedElements = useMemo(
    () => elements.filter((item) => item.placement.kind === "detached"),
    [elements],
  );

  const selectedElement =
    selectedId === null
      ? null
      : (elements.find((item) => item.service.id === selectedId) ?? null);

  const filterSummaryParts: string[] = [];
  if (severity !== null) {
    filterSummaryParts.push(SEVERITY_META[severity].word.toLowerCase());
  }
  if (category !== "all") {
    filterSummaryParts.push(CATEGORY_LABELS[category].toLowerCase());
  }
  if (query.trim().length > 0) {
    filterSummaryParts.push(`"${query.trim()}"`);
  }

  return (
    <section
      className="pt-section"
      aria-label="Homelab Periodic Table"
      data-has-filter={hasFilter ? "true" : undefined}
    >
      <PeriodicToolbar
        query={query}
        category={category}
        counts={counts}
        onQueryChange={setQuery}
        onCategoryChange={setCategory}
      />

      <div className="pt-canvas">
        <div className="pt-zone-headers" aria-hidden="true">
          <div className="pt-zone-label pt-zone-consoles">
            <span>Operator Consoles</span>
            <span className="pt-zone-count mono">{counts.console}</span>
          </div>
          <div className="pt-zone-label pt-zone-products">
            <span>Products &amp; The Storm</span>
            <span className="pt-zone-count mono">
              {`${String(counts.product)} + ${String(counts.storm)}`}
            </span>
          </div>
          <div className="pt-zone-label pt-zone-platform">
            <span>Platform &amp; Infra</span>
            <span className="pt-zone-count mono">
              {`${String(counts.platform - detachedElements.length)} + ${String(detachedElements.length)}`}
            </span>
          </div>
        </div>

        <div
          className="pt-grid"
          role="region"
          aria-label={`Periodic table of ${String(elements.length)} homelab services`}
        >
          <PeriodicValley
            segments={valleySegments}
            activeSeverity={severity}
            hasFilter={hasFilter}
            matchCount={matchSet.size}
            totalCount={elements.length}
            filterSummary={filterSummaryParts.join(" · ")}
            onSelectSeverity={setSeverity}
            onReset={() => {
              setQuery("");
              setCategory("all");
              setSeverity(null);
            }}
          />
          <PeriodicTileList
            elements={mainElements}
            hasFilter={hasFilter}
            matchSet={matchSet}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </div>

        <div
          className="pt-detached-wrap"
          role="region"
          aria-label="Data layers and cluster baselines"
        >
          <div className="pt-detached-label pt-detached-row-1">
            <span className="pt-detached-title">Data Layers</span>
            <span className="pt-detached-sub">
              Postgres &amp; execution plane
            </span>
          </div>
          <div className="pt-detached-note pt-detached-row-1 mono">
            44–46 · Anchored to Delivery &amp; Temporal
          </div>

          <div className="pt-detached-label pt-detached-row-2">
            <span className="pt-detached-title">Cluster Baselines</span>
            <span className="pt-detached-sub">
              Policy, platform &amp; obs charts
            </span>
          </div>
          <div className="pt-detached-note pt-detached-row-2 mono">
            47–49 · Applied cluster-wide via GitOps
          </div>

          <PeriodicTileList
            elements={detachedElements}
            hasFilter={hasFilter}
            matchSet={matchSet}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </div>
      </div>

      <div className="pt-foot">
        <span>
          Select any element to inspect live status, signals, and{" "}
          <span className="mono">toolkit</span> command.
        </span>
        <span className="mono">
          {`ops-model/services.json · ${String(elements.length)} / ${String(elements.length)} mapped`}
        </span>
      </div>

      <ElementInspectorSheet
        element={selectedElement}
        totalElements={elements.length}
        onClose={() => {
          setSelectedId(null);
        }}
      />
    </section>
  );
}
