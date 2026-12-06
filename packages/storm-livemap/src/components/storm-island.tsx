import { Search, SunMoon } from "lucide-react";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  StormSiteMenu,
  StormWorldMenu,
} from "#src/components/storm-island-menus.tsx";
import type {
  MapSummary,
  MarkerSetSummary,
  OnlinePlayer,
} from "#src/engine/bluemap-contract.ts";
import type { ForumViewerState } from "#src/engine/use-livemap.ts";
import type { StormThemeState } from "#src/theme/storm-theme-bridge.ts";
import { searchLiveMap, type SearchResult } from "#src/worlds/search.ts";
import { getStormWorldMeta } from "#src/worlds/storm-worlds.ts";

export type StormIslandProps = {
  readonly maps: readonly MapSummary[];
  readonly activeMapId: string | null;
  readonly players: readonly OnlinePlayer[];
  readonly markerSets: readonly MarkerSetSummary[];
  readonly forumViewer: ForumViewerState;
  readonly themeState: StormThemeState;
  readonly displayPanelOpen: boolean;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly onSwitchMap: (mapId: string) => void;
  readonly onToggleDisplayPanel: () => void;
  readonly onSelectSearchResult: (result: SearchResult) => void;
  readonly onCopyServerIp: () => void;
};

export function StormIsland({
  maps,
  activeMapId,
  players,
  markerSets,
  forumViewer,
  themeState,
  displayPanelOpen,
  searchInputRef,
  onSwitchMap,
  onToggleDisplayPanel,
  onSelectSearchResult,
  onCopyServerIp,
}: StormIslandProps): React.JSX.Element {
  const [siteMenuOpen, setSiteMenuOpen] = useState(false);
  const [worldMenuOpen, setWorldMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  const activeMap = useMemo(
    () => maps.find((m) => m.id === activeMapId) ?? maps[0],
    [maps, activeMapId],
  );
  const activeWorldLabel = useMemo(
    () =>
      activeMap === undefined
        ? "Loading world…"
        : getStormWorldMeta(activeMap.id, activeMap.name).label,
    [activeMap],
  );

  const searchResults = useMemo(
    () =>
      searchLiveMap({
        query,
        players,
        markerSets,
        defaultY: activeMap?.startPos.y ?? 65,
        limit: 8,
      }),
    [query, players, markerSets, activeMap?.startPos.y],
  );

  const showSearchPopover = searchFocused && query.trim() !== "";
  const clampedActiveIndex =
    searchResults.length === 0
      ? 0
      : Math.min(activeIndex, searchResults.length - 1);

  const handleChooseResult = useCallback(
    (result: SearchResult) => {
      onSelectSearchResult(result);
      setQuery("");
      setSearchFocused(false);
      setActiveIndex(0);
      searchInputRef.current?.blur();
    },
    [onSelectSearchResult, searchInputRef],
  );

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setQuery("");
      setSearchFocused(false);
      searchInputRef.current?.blur();
      return;
    }
    if (searchResults.length === 0) {
      return;
    }
    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % searchResults.length);
        break;
      }
      case "ArrowUp": {
        event.preventDefault();
        setActiveIndex(
          (prev) => (prev - 1 + searchResults.length) % searchResults.length,
        );
        break;
      }
      case "Enter": {
        const selected = searchResults[clampedActiveIndex];
        if (selected !== undefined) {
          event.preventDefault();
          handleChooseResult(selected);
        }
        break;
      }
      default: {
        break;
      }
    }
  };

  const themePillLabel =
    themeState.mode === "dark"
      ? `${themeState.resolvedThemeName} · Dark`
      : themeState.resolvedThemeName;

  return (
    <div
      className="c-island hud-glass"
      role="toolbar"
      aria-label="The Storm LiveMap navigation"
    >
      <StormSiteMenu
        open={siteMenuOpen}
        forumViewer={forumViewer}
        onOpenChange={(next) => {
          setSiteMenuOpen(next);
          if (next) {
            setWorldMenuOpen(false);
            setSearchFocused(false);
          }
        }}
        onCopyServerIp={onCopyServerIp}
      />

      <StormWorldMenu
        open={worldMenuOpen}
        maps={maps}
        activeMapId={activeMapId}
        activeWorldLabel={activeWorldLabel}
        players={players}
        onOpenChange={(next) => {
          setWorldMenuOpen(next);
          if (next) {
            setSiteMenuOpen(false);
            setSearchFocused(false);
          }
        }}
        onSwitchMap={onSwitchMap}
      />

      <div className="c-search" ref={searchWrapRef}>
        <Search size={14} aria-hidden="true" className="c-search-icon" />
        <input
          ref={searchInputRef}
          type="search"
          role="combobox"
          aria-label="Search towns, plots, players, or coordinates"
          aria-expanded={showSearchPopover}
          aria-controls="storm-search-results"
          aria-autocomplete="list"
          placeholder="Search towns, plots, players…"
          autoComplete="off"
          value={query}
          onFocus={() => {
            setSearchFocused(true);
            setSiteMenuOpen(false);
            setWorldMenuOpen(false);
          }}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (
              next instanceof Node &&
              searchWrapRef.current?.contains(next) === true
            ) {
              return;
            }
            setSearchFocused(false);
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
            setSearchFocused(true);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        <kbd className="lm-kbd" aria-hidden="true">
          /
        </kbd>

        {showSearchPopover ? (
          <div
            id="storm-search-results"
            role="listbox"
            aria-label="Search results"
            className="lm-popover lm-search-popover hud-glass"
          >
            {searchResults.length === 0 ? (
              <div className="lm-empty-note">
                No matches for &ldquo;{query.trim()}&rdquo;
              </div>
            ) : (
              searchResults.map((result, index) => {
                const isSelected = index === clampedActiveIndex;
                return (
                  <button
                    key={result.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`lm-option${isSelected ? " is-active" : ""}`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => {
                      handleChooseResult(result);
                    }}
                  >
                    <span className="lm-badge">{result.badge}</span>
                    <span className="lm-option-meta">
                      <span className="lm-option-name">{result.label}</span>
                      <span className="lm-option-desc">{result.subtitle}</span>
                    </span>
                    <span className="lm-search-coords">
                      {result.x}, {result.z}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        ) : null}
      </div>

      <button
        type="button"
        className={`c-theme-cap${displayPanelOpen ? " is-active" : ""}`}
        aria-pressed={displayPanelOpen}
        title="Display & Storm Theme"
        onClick={onToggleDisplayPanel}
      >
        <SunMoon size={13} aria-hidden="true" />
        <span>{themePillLabel}</span>
      </button>
    </div>
  );
}
