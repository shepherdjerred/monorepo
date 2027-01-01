import { Compass, LocateFixed, Minus, Plus } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type {
  LiveMapEngine,
  MarkerItem,
  ViewMode,
} from "#src/engine/livemap-contract.ts";
import {
  forgetDetailChoice,
  rememberDetailChoice,
} from "#src/engine/phone-detail.ts";
import {
  useLiveMapActions,
  useLiveMapShortcuts,
  type LiveMapActions,
  type SearchTarget,
} from "#src/engine/use-livemap-actions.ts";
import { useWorldPlayers } from "#src/engine/use-world-players.ts";
import { Choices, DisplaySettings } from "#src/next/display-panel.tsx";
import { isTownLayer, type Scope } from "#src/next/find.ts";
import { FindPage } from "#src/next/find-page.tsx";
import type { FrameProps } from "#src/next/frame.tsx";
import { About, PlayersList } from "#src/next/panels.tsx";
import { phoneActions } from "#src/next/phone-actions.tsx";
import { GoBar, QuickChips } from "#src/next/phone-bars.tsx";
import { PlaceDeck, type Deck } from "#src/next/place-deck.tsx";
import { Coordinates, StatusBanner, Toast } from "#src/next/status.tsx";
import { Tool, usableViews } from "#src/next/tools.tsx";
import { getStormWorldName } from "#src/worlds/storm-worlds.ts";

/** The camera's distance: a narrow screen fits a town from further away. */
const FROM_AFAR = { distance: 260, quiet: true };
const CLOSE_UP = { distance: 90, quiet: true };

/** The open search page. Each visit starts without what was typed before. */
type Search = { readonly scope: Scope; readonly visit: number };

function PhoneSettings({
  engine,
  actions,
  canSwitchView,
}: {
  readonly engine: LiveMapEngine;
  readonly actions: LiveMapActions;
  readonly canSwitchView: boolean;
}): React.JSX.Element {
  const { snapshot } = actions;
  return (
    <>
      {canSwitchView ? (
        <div className="lmPanelBody">
          <Choices
            label="View"
            value={snapshot.viewMode === "flat" ? "flat" : "perspective"}
            choices={[
              { value: "flat", label: "2D" },
              { value: "perspective", label: "3D" },
            ]}
            onChange={engine.setViewMode}
          />
        </div>
      ) : null}
      <DisplaySettings
        engine={engine}
        renderSettings={snapshot.renderSettings}
        controlsSettings={snapshot.controlsSettings}
        canFly={false}
        onSetDetail={(scale) => {
          rememberDetailChoice();
          engine.setSuperSampling(scale);
        }}
        onReset={() => {
          forgetDetailChoice();
          actions.resetAllSettings();
        }}
      />
    </>
  );
}

/**
 * The map fills a phone's screen. One search finds everything on it, and the
 * parts over it stay clear of the notch.
 */
export function PhoneFrame({
  engine,
  mockPreview,
  searchSlot,
  readPlayersIn,
}: FrameProps): React.JSX.Element {
  const [search, setSearch] = useState<Search | null>(null);
  const [deck, setDeck] = useState<Deck | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const openSearch = useCallback((scope: Scope) => {
    setSearch((last) => ({ scope, visit: (last?.visit ?? 0) + 1 }));
  }, []);
  const searchTarget = useRef<SearchTarget>({
    focus: () => {
      openSearch("all");
    },
    select: () => {
      // Opening the search page already starts it empty.
    },
  });

  const askForName = useCallback(() => {
    flushSync(() => {
      openSearch("players");
    });
    nameInput.current?.focus();
  }, [openSearch]);
  const closeDeck = useCallback(() => {
    setDeck(null);
    searchButton.current?.focus();
  }, []);
  const onEscape = useCallback(() => {
    // Escape in the search page closes only that.
    if (deck !== null && dialog.current === null) {
      closeDeck();
    }
  }, [closeDeck, deck]);
  useLiveMapShortcuts({ searchInputRef: searchTarget, onEscape });
  const actions = useLiveMapActions({ engine, onNeedsIdentity: askForName });
  const { snapshot, autoLocate, activeMap } = actions;
  const { players, counts } = useWorldPlayers(readPlayersIn, snapshot);

  const views = usableViews(activeMap).filter((view) => view !== "free");
  const isFlat = snapshot.viewMode === "flat";
  const otherView: ViewMode = isFlat ? "perspective" : "flat";
  const worldName =
    activeMap === undefined
      ? ""
      : getStormWorldName(activeMap.id, activeMap.name);
  const townLayer = snapshot.markerSets.find((layer) => isTownLayer(layer));
  const shownDeck =
    deck !== null && deck.mapId === snapshot.activeMapId ? deck : null;

  /** Leaves the search page, then does something to the map behind it. */
  const onMap =
    <Input extends readonly unknown[]>(run: (...input: Input) => void) =>
    (...input: Input) => {
      dialog.current?.close();
      setDeck(null);
      run(...input);
    };
  const openPlace = onMap((place: MarkerItem) => {
    const inTown = townLayer?.id === place.setId;
    const among = inTown
      ? townLayer.markers.filter(({ listed }) => listed)
      : [place];
    actions.flyToMarker(place, FROM_AFAR);
    setDeck({
      opened: Date.now(),
      mapId: snapshot.activeMapId,
      title: inTown ? "Towns" : "Place",
      places: among,
      first: Math.max(
        0,
        among.findIndex(({ id }) => id === place.id),
      ),
    });
  });

  const mapActions = phoneActions({
    actions,
    otherView: views.length < 2 ? null : otherView,
    onSetViewMode: engine.setViewMode,
    onMap,
    onShowSettings: () => {
      openSearch("view");
    },
  });
  const toast = <Toast message={actions.toastMessage} />;

  return (
    <>
      {createPortal(
        <GoBar
          buttonRef={searchButton}
          players={players}
          onShow={openSearch}
        />,
        searchSlot,
      )}
      <main className="lmStage lmPhone" data-mock-preview={mockPreview}>
        <h1 className="stormVisuallyHidden">LiveMap</h1>
        <QuickChips
          worldName={worldName}
          hasTowns={townLayer !== undefined}
          isFlat={isFlat}
          {...(views.length > 1 && {
            onSwitchView: () => {
              engine.setViewMode(otherView);
            },
          })}
          onShow={openSearch}
        />
        <div className="lmBottom">
          <div className="lmCorners">
            <div className="lmCorner">
              <StatusBanner engine={engine} actions={actions} />
              <Coordinates engine={engine} onCopy={actions.copyCoords} />
            </div>
            <div className="lmToolGroup" role="group" aria-label="Camera">
              <Tool label="Zoom in" onClick={actions.zoomIn}>
                <Plus size={20} aria-hidden="true" />
              </Tool>
              <Tool label="Zoom out" onClick={actions.zoomOut}>
                <Minus size={20} aria-hidden="true" />
              </Tool>
              <Tool label="Point north" onClick={actions.resetNorth}>
                <Compass size={20} aria-hidden="true" />
              </Tool>
              <Tool label="Find me" onClick={actions.locateMe}>
                <LocateFixed size={20} aria-hidden="true" />
              </Tool>
            </div>
          </div>
          {shownDeck === null ? null : (
            <PlaceDeck
              key={shownDeck.opened}
              deck={shownDeck}
              onGoTo={(place) => {
                actions.flyToMarker(place, FROM_AFAR);
              }}
              onZoomIn={(place) => {
                actions.flyToMarker(place, CLOSE_UP);
              }}
              onCopyLink={actions.copyPermalink}
              onClose={closeDeck}
            />
          )}
        </div>
        {search === null ? toast : null}
      </main>
      {search === null ? null : (
        <FindPage
          key={search.visit}
          scope={search.scope}
          dialogRef={dialog}
          maps={snapshot.maps}
          activeMapId={snapshot.activeMapId}
          worldName={worldName}
          counts={counts}
          players={players}
          layers={snapshot.markerSets}
          actions={mapActions}
          defaultY={activeMap?.startPos.y ?? 65}
          onChangeScope={(scope) => {
            setSearch({ ...search, scope });
          }}
          onClosed={() => {
            // Something may have opened it again since.
            setSearch((now) => (now?.visit === search.visit ? null : now));
          }}
          onSwitchMap={onMap(actions.switchMap)}
          onFollowPlayer={onMap(actions.followPlayer)}
          onOpenPlace={openPlace}
          onGoToCoordinates={onMap(actions.selectSearchResult)}
          onToggleLayer={engine.toggleMarkerSet}
          playersList={
            <PlayersList
              players={players}
              followingPlayerUuid={snapshot.followingPlayerUuid}
              rememberedName={autoLocate.rememberedIdentity?.name ?? ""}
              nameInputRef={nameInput}
              onFollowPlayer={onMap(actions.followPlayer)}
              onStopFollowing={actions.stopFollowing}
              onRememberPlayer={autoLocate.rememberPlayer}
            />
          }
          settings={
            <PhoneSettings
              engine={engine}
              actions={actions}
              canSwitchView={views.length > 1}
            />
          }
          about={<About engineVersion={snapshot.engineVersion} />}
          toast={toast}
        />
      )}
    </>
  );
}
