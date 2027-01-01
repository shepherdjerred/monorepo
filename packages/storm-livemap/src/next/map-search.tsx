import { useId, useState, type KeyboardEvent, type RefObject } from "react";
import type {
  MarkerSetSummary,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";
import { searchLiveMap, type SearchResult } from "#src/worlds/search.ts";
import { getStormWorldName } from "#src/worlds/storm-worlds.ts";

/** Where a result is: a player's world, or a place's coordinates. */
function whereIs(
  result: SearchResult,
  players: readonly OnlinePlayer[],
): string {
  if (result.kind !== "player") {
    return `${String(result.x)}, ${String(result.z)}`;
  }
  const mapId = players.find(({ uuid }) => uuid === result.playerUuid)?.mapId;
  return mapId === undefined || mapId === null
    ? "Another world"
    : getStormWorldName(mapId);
}

export function MapSearch({
  inputRef,
  players,
  markerSets,
  defaultY,
  onSelect,
}: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly players: readonly OnlinePlayer[];
  readonly markerSets: readonly MarkerSetSummary[];
  readonly defaultY: number;
  readonly onSelect: (result: SearchResult) => void;
}): React.JSX.Element {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState(0);

  const results = searchLiveMap({ query, players, markerSets, defaultY });
  const shown = open && query.trim() !== "";
  // Live updates can shorten the list under the cursor.
  const active = Math.min(chosen, results.length - 1);
  const optionId = (index: number) => `${listId}-${String(index)}`;

  const close = () => {
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  };
  const select = (result: SearchResult | undefined) => {
    if (result !== undefined) {
      onSelect(result);
      close();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined && results.length > 0) {
      event.preventDefault();
      setChosen((active + step + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      select(results[active]);
    } else if (event.key === "Escape") {
      close();
    }
  };

  return (
    <div className="lmSearch">
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        className="lmInput"
        aria-label="Search towns, players or coordinates"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={listId}
        aria-activedescendant={
          shown && active >= 0 ? optionId(active) : undefined
        }
        placeholder="Town, player or 120, -340"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setChosen(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      <kbd className="lmKey" aria-hidden="true">
        /
      </kbd>
      <div className="lmResults" hidden={!shown}>
        <div id={listId} role="listbox" aria-label="Search results">
          {results.map((result, index) => (
            <button
              type="button"
              tabIndex={-1}
              key={result.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className="lmResult"
              // Keeps the focus, and so the list, until the click lands.
              onPointerDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                select(result);
              }}
            >
              <span className="lmResultKind">{result.badge}</span>
              <span className="lmResultName">{result.label}</span>
              <span className="lmResultPlace">{whereIs(result, players)}</span>
            </button>
          ))}
        </div>
        <p className="lmNote" role="status">
          {shown && results.length === 0
            ? `Nothing found for “${query.trim()}” in this world.`
            : ""}
        </p>
      </div>
    </div>
  );
}
