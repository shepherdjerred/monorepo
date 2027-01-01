import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import type {
  MarkerItem,
  MarkerSetSummary,
} from "#src/engine/livemap-contract.ts";
import { cleanMarkerLabel } from "#src/worlds/search.ts";

/** BlueMap's own set of player heads, which has the Players panel. */
export const PLAYER_SET_ID = "bm-players";
/** Shorter lists are quicker to read than to filter. */
const FILTER_FROM = 6;

const OUTLINE = "#4dccc4";
/** The colours the plugin draws on the map. The other layers are pins. */
const LAYER_COLOURS: ReadonlyMap<string, string> = new Map([
  ["towns", OUTLINE],
  ["plots", OUTLINE],
  ["heritage", OUTLINE],
  ["camps", "#e0a045"],
  ["border", "#e03c31"],
]);

export function layerColour(id: string): string | undefined {
  return LAYER_COLOURS.get(id.replace(/^thestorm-/u, ""));
}

function Places({
  label,
  places,
  onGoTo,
}: {
  readonly label: string;
  readonly places: readonly MarkerItem[];
  readonly onGoTo: (place: MarkerItem) => void;
}): React.JSX.Element {
  const [filter, setFilter] = useState("");
  const canFilter = places.length >= FILTER_FROM;
  const wanted = canFilter ? filter.trim().toLowerCase() : "";
  const shown = places.filter((place) =>
    cleanMarkerLabel(place.label).toLowerCase().includes(wanted),
  );
  return (
    <>
      {canFilter ? (
        <input
          type="text"
          className="lmInput"
          aria-label={`Filter ${label}`}
          placeholder={`Filter ${label.toLowerCase()}`}
          autoComplete="off"
          spellCheck={false}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
          }}
        />
      ) : null}
      <ul className="lmPlaces">
        {shown.map((place) => (
          <li key={place.id}>
            <button
              type="button"
              className="lmPlace"
              onClick={() => {
                onGoTo(place);
              }}
            >
              <span>{cleanMarkerLabel(place.label)}</span>
              <span className="lmMuted">
                {Math.round(place.position.x)}, {Math.round(place.position.z)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 ? <p className="lmText">Nothing found.</p> : null}
    </>
  );
}

function Layer({
  layer,
  onToggle,
  onGoTo,
}: {
  readonly layer: MarkerSetSummary;
  readonly onToggle: (setId: string, visible: boolean) => void;
  readonly onGoTo: (place: MarkerItem) => void;
}): React.JSX.Element {
  const placesId = useId();
  const [open, setOpen] = useState(false);
  // BlueMap names this set "Player" and counts the players in every world.
  const isPlayers = layer.id === PLAYER_SET_ID;
  const label = isPlayers ? "Player heads" : layer.label;
  const places = isPlayers ? [] : layer.markers.filter(({ listed }) => listed);
  const name = (
    <>
      <span
        className="lmSwatch"
        style={{ backgroundColor: layerColour(layer.id) }}
      />
      <strong className="lmLayerLabel">{label}</strong>
      {isPlayers ? null : (
        <span className="lmMuted">
          {layer.count}
          <span className="lmUnit">
            {layer.count === 1 ? " place" : " places"}
          </span>
        </span>
      )}
    </>
  );
  return (
    <li className="lmLayer">
      <div className="lmLayerRow">
        <input
          type="checkbox"
          className="lmLayerShown"
          aria-label={`Show ${label}`}
          checked={layer.visible}
          disabled={!layer.toggleable}
          onChange={(event) => {
            onToggle(layer.id, event.target.checked);
          }}
        />
        {places.length === 0 ? (
          <span className="lmLayerName">{name}</span>
        ) : (
          <button
            type="button"
            className="lmLayerName"
            aria-expanded={open}
            aria-controls={placesId}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {name}
            <ChevronRight className="lmChevron" size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      <div id={placesId} className="lmLayerPlaces" hidden={!open}>
        {open ? <Places label={label} places={places} onGoTo={onGoTo} /> : null}
      </div>
    </li>
  );
}

/** The world's layers, which open to the places in them. */
export function LayersList({
  layers,
  onToggleLayer,
  onGoTo,
}: {
  readonly layers: readonly MarkerSetSummary[];
  readonly onToggleLayer: (setId: string, visible: boolean) => void;
  readonly onGoTo: (place: MarkerItem) => void;
}): React.JSX.Element {
  return layers.length === 0 ? (
    <p className="lmNote">This world has nothing marked on it.</p>
  ) : (
    <ul className="lmLayers">
      {layers.map((layer) => (
        <Layer
          key={layer.id}
          layer={layer}
          onToggle={onToggleLayer}
          onGoTo={onGoTo}
        />
      ))}
    </ul>
  );
}
