import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type {
  MarkerItem,
  MarkerSetSummary,
} from "#src/engine/livemap-contract.ts";
import { isFromOlderMaps } from "#src/engine/older-maps.ts";
import { cleanMarkerLabel } from "#src/worlds/search.ts";

/** BlueMap's own set of player heads, which has the Players panel. */
export const PLAYER_SET_ID = "bm-players";
/** Shorter lists are quicker to read than to filter. */
const FILTER_FROM = 6;

const OLDER_MAPS = "From older maps";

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
  return LAYER_COLOURS.get(id.replace(/^thestorm-(?:old-)?/u, ""));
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

/** A switch and a name, which opens to what is in it. */
function Row({
  label,
  about,
  colour,
  shown,
  canToggle,
  onToggle,
  children,
}: {
  readonly label: string;
  readonly about: ReactNode;
  readonly colour?: string | undefined;
  readonly shown: boolean | "some";
  readonly canToggle: boolean;
  readonly onToggle: (visible: boolean) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const insideId = useId();
  const [open, setOpen] = useState(false);
  const name = (
    <>
      <span className="lmSwatch" style={{ backgroundColor: colour }} />
      <strong className="lmLayerLabel">{label}</strong>
      {about}
    </>
  );
  return (
    <li className="lmLayer">
      <div className="lmLayerRow">
        <input
          ref={(input) => {
            if (input !== null) {
              input.indeterminate = shown === "some";
            }
          }}
          type="checkbox"
          className="lmLayerShown"
          aria-label={`Show ${label}`}
          checked={shown === true}
          disabled={!canToggle}
          onChange={(event) => {
            onToggle(event.target.checked);
          }}
        />
        {children === null ? (
          <span className="lmLayerName">{name}</span>
        ) : (
          <button
            type="button"
            className="lmLayerName"
            aria-expanded={open}
            aria-controls={insideId}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {name}
            <ChevronRight className="lmChevron" size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      <div id={insideId} hidden={!open}>
        {open ? children : null}
      </div>
    </li>
  );
}

type LayersProps = {
  readonly layers: readonly MarkerSetSummary[];
  readonly onToggleLayer: (setId: string, visible: boolean) => void;
  readonly onGoTo: (place: MarkerItem) => void;
};

function Layer({
  layer,
  onToggleLayer,
  onGoTo,
}: Omit<LayersProps, "layers"> & {
  readonly layer: MarkerSetSummary;
}): React.JSX.Element {
  // BlueMap names this set "Player" and counts the players in every world.
  const isPlayers = layer.id === PLAYER_SET_ID;
  const label = isPlayers ? "Player heads" : layer.label;
  const places = isPlayers ? [] : layer.markers.filter(({ listed }) => listed);
  return (
    <Row
      label={label}
      about={
        isPlayers ? null : (
          <span className="lmMuted">
            {layer.count}
            <span className="lmUnit">
              {layer.count === 1 ? " place" : " places"}
            </span>
          </span>
        )
      }
      colour={layerColour(layer.id)}
      shown={layer.visible}
      canToggle={layer.toggleable}
      onToggle={(visible) => {
        onToggleLayer(layer.id, visible);
      }}
    >
      {places.length === 0 ? null : (
        <div className="lmLayerPlaces">
          <Places label={label} places={places} onGoTo={onGoTo} />
        </div>
      )}
    </Row>
  );
}

/** One switch for everything from the older maps, and one for each kind. */
function OlderMaps(props: LayersProps): React.JSX.Element {
  const { layers, onToggleLayer } = props;
  const showing = layers.filter(({ visible }) => visible).length;
  const places = layers.reduce((sum, { count }) => sum + count, 0);
  return (
    <Row
      label={OLDER_MAPS}
      about={
        <span className="lmMuted">
          <span className="lmTotal">{places}</span>
          <span className="lmUnit">
            {showing} of {layers.length} kinds showing
          </span>
        </span>
      }
      shown={showing === 0 ? false : showing === layers.length || "some"}
      canToggle
      onToggle={(visible) => {
        for (const { id } of layers) {
          onToggleLayer(id, visible);
        }
      }}
    >
      <ul className="lmLayers lmKinds">
        {layers.map((layer) => (
          <Layer key={layer.id} {...props} layer={layer} />
        ))}
      </ul>
    </Row>
  );
}

/** What a search finds a layer with. */
export function layerWords(layer: MarkerSetSummary): string {
  const group = isFromOlderMaps(layer) ? OLDER_MAPS : "";
  return `${layer.label} ${group}`.toLowerCase();
}

/** The layers a search found, each by itself. */
export function FoundLayers(props: LayersProps): React.JSX.Element {
  return (
    <ul className="lmLayers">
      {props.layers.map((layer) => (
        <Layer key={layer.id} {...props} layer={layer} />
      ))}
    </ul>
  );
}

/** The world's layers, which open to the places in them. */
export function LayersList(props: LayersProps): React.JSX.Element {
  const current = props.layers.filter((layer) => !isFromOlderMaps(layer));
  const older = props.layers.filter(
    (layer) => isFromOlderMaps(layer) && layer.count > 0,
  );
  return current.length + older.length === 0 ? (
    <p className="lmNote">This world has nothing marked on it.</p>
  ) : (
    <ul className="lmLayers">
      {current.map((layer) => (
        <Layer key={layer.id} {...props} layer={layer} />
      ))}
      {older.length === 0 ? null : <OlderMaps {...props} layers={older} />}
    </ul>
  );
}
