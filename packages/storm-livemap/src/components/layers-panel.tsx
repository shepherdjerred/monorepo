import { Switch } from "@base-ui/react/switch";
import { ChevronDown, ChevronRight, MapPin } from "lucide-react";
import { useState } from "react";
import type {
  MarkerItem,
  MarkerSetSummary,
} from "#src/engine/bluemap-contract.ts";
import { cleanMarkerLabel } from "#src/worlds/search.ts";

export type LayersPanelProps = {
  readonly markerSets: readonly MarkerSetSummary[];
  readonly onToggleMarkerSet: (setId: string, visible: boolean) => void;
  readonly onFlyToMarker: (marker: MarkerItem) => void;
};

function layerDotColor(setId: string, label: string): string {
  const lower = `${setId} ${label}`.toLowerCase();
  if (lower.includes("town")) {
    return "#0ea5e9";
  }
  if (lower.includes("plot")) {
    return "#a855f7";
  }
  if (lower.includes("camp")) {
    return "#f59e0b";
  }
  if (lower.includes("grave")) {
    return "#64748b";
  }
  if (lower.includes("border")) {
    return "#ef4444";
  }
  return "#22c55e";
}

export function LayersPanel({
  markerSets,
  onToggleMarkerSet,
  onFlyToMarker,
}: LayersPanelProps): React.JSX.Element {
  const [expandedSetId, setExpandedSetId] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");

  if (markerSets.length === 0) {
    return (
      <div className="lm-empty-note">
        No marker layers loaded for this world.
      </div>
    );
  }

  return (
    <>
      {markerSets.map((set) => {
        const listedMarkers = set.markers.filter((m) => m.listed);
        const isExpanded = expandedSetId === set.id;
        const filterLower = filterText.trim().toLowerCase();
        const filteredMarkers =
          filterLower === ""
            ? listedMarkers
            : listedMarkers.filter((m) =>
                cleanMarkerLabel(m.label).toLowerCase().includes(filterLower),
              );

        return (
          <div className="lm-layer-group" key={set.id}>
            <div className="lm-row">
              <button
                type="button"
                className="lm-layer-expand"
                disabled={listedMarkers.length === 0}
                aria-expanded={isExpanded}
                onClick={() => {
                  setExpandedSetId(isExpanded ? null : set.id);
                  setFilterText("");
                }}
              >
                {listedMarkers.length > 0 ? (
                  isExpanded ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )
                ) : (
                  <span className="lm-layer-spacer" aria-hidden="true" />
                )}
                <span
                  className="lm-layer-dot"
                  style={{ background: layerDotColor(set.id, set.label) }}
                  aria-hidden="true"
                />
                <strong>{set.label}</strong>
                <span className="lm-muted-sub">({set.count})</span>
              </button>

              <Switch.Root
                className="lm-switch"
                checked={set.visible}
                disabled={!set.toggleable}
                aria-label={`Toggle ${set.label}`}
                onCheckedChange={(checked) => {
                  onToggleMarkerSet(set.id, checked);
                }}
              >
                <Switch.Thumb className="lm-switch-thumb" />
              </Switch.Root>
            </div>

            {isExpanded && listedMarkers.length > 0 ? (
              <div className="lm-marker-list">
                {listedMarkers.length > 5 ? (
                  <input
                    type="search"
                    className="lm-input lm-marker-filter"
                    aria-label={`Filter ${set.label}`}
                    placeholder={`Filter ${set.label.toLowerCase()}…`}
                    value={filterText}
                    onChange={(event) => {
                      setFilterText(event.target.value);
                    }}
                  />
                ) : null}
                {filteredMarkers.length === 0 ? (
                  <div className="lm-empty-note">No matching markers.</div>
                ) : (
                  filteredMarkers.slice(0, 40).map((marker) => (
                    <button
                      key={marker.id}
                      type="button"
                      className="lm-marker-row"
                      onClick={() => {
                        onFlyToMarker(marker);
                      }}
                    >
                      <MapPin size={12} aria-hidden="true" />
                      <span className="lm-marker-label">
                        {cleanMarkerLabel(marker.label)}
                      </span>
                      <span className="lm-search-coords">
                        {Math.round(marker.position.x)},{" "}
                        {Math.round(marker.position.z)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
