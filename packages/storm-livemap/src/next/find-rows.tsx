import { Globe, Hash, MapPin } from "lucide-react";
import type { ReactNode } from "react";
import type {
  MapSummary,
  MarkerItem,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";
import type { Found, MapAction } from "#src/next/find.ts";
import { layerColour } from "#src/next/layers-panel.tsx";
import { Head } from "#src/next/panels.tsx";
import { cleanMarkerLabel, type SearchResult } from "#src/worlds/search.ts";
import {
  getStormWorldName,
  groupStormWorlds,
} from "#src/worlds/storm-worlds.ts";

function Row({
  icon,
  title,
  detail,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail?: string;
  readonly onClick: () => void;
}): React.JSX.Element {
  return (
    <li className="lmRowItem">
      <button type="button" className="lmRow" onClick={onClick}>
        {icon}
        <span className="lmRowText">
          <strong>{title}</strong>
          {detail === undefined ? null : (
            <span className="lmMuted">{detail}</span>
          )}
        </span>
      </button>
    </li>
  );
}

function Icon({
  colour,
  children,
}: {
  readonly colour?: string | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <span
      className="lmRowIcon"
      aria-hidden="true"
      style={{
        backgroundColor: colour,
        color: colour === undefined ? undefined : "#14181c",
      }}
    >
      {children}
    </span>
  );
}

export function PlaceRow({
  place,
  detail,
  onChoose,
}: {
  readonly place: MarkerItem;
  readonly detail?: string;
  readonly onChoose: (place: MarkerItem) => void;
}): React.JSX.Element {
  const { x, z } = place.position;
  const coordinates = `${String(Math.round(x))}, ${String(Math.round(z))}`;
  return (
    <Row
      icon={
        <Icon colour={layerColour(place.setId)}>
          <MapPin size={18} />
        </Icon>
      }
      title={cleanMarkerLabel(place.label)}
      detail={detail === undefined ? coordinates : `${detail}, ${coordinates}`}
      onClick={() => {
        onChoose(place);
      }}
    />
  );
}

export function ActionRow({
  action,
}: {
  readonly action: MapAction;
}): React.JSX.Element {
  return (
    <Row
      icon={<Icon>{action.icon}</Icon>}
      title={action.label}
      onClick={action.run}
    />
  );
}

export function Worlds({
  maps,
  activeMapId,
  counts,
  onSwitchMap,
}: {
  readonly maps: readonly MapSummary[];
  readonly activeMapId: string | null;
  readonly counts: ReadonlyMap<string, number>;
  readonly onSwitchMap: (mapId: string) => void;
}): React.JSX.Element {
  return (
    <div className="lmWorldGrid">
      {groupStormWorlds(maps)
        .flatMap(({ worlds }) => worlds)
        .map(({ map }) => {
          const count = counts.get(map.id) ?? 0;
          const here = map.id === activeMapId;
          return (
            <button
              key={map.id}
              type="button"
              className="lmWorldCard"
              aria-current={here ? "true" : undefined}
              onClick={() => {
                onSwitchMap(map.id);
              }}
            >
              <strong>{getStormWorldName(map.id, map.name)}</strong>
              <span className="lmMuted">
                {[
                  ...(here ? ["You're here"] : []),
                  ...(count === 0 ? [] : [`${String(count)} online`]),
                ].join(", ")}
              </span>
            </button>
          );
        })}
    </div>
  );
}

export type Chosen = {
  readonly onSwitchMap: (mapId: string) => void;
  readonly onFollowPlayer: (player: OnlinePlayer) => void;
  readonly onOpenPlace: (place: MarkerItem) => void;
  readonly onGoToCoordinates: (result: SearchResult) => void;
};

export function choose(found: Found, on: Chosen): void {
  switch (found.kind) {
    case "world":
      on.onSwitchMap(found.map.id);
      break;
    case "player":
      on.onFollowPlayer(found.player);
      break;
    case "place":
      on.onOpenPlace(found.place);
      break;
    case "coordinates":
      on.onGoToCoordinates(found.result);
      break;
    case "action":
      found.action.run();
      break;
  }
}

export function FoundRow({
  found,
  on,
}: {
  readonly found: Found;
  readonly on: Chosen;
}): React.JSX.Element {
  const onClick = () => {
    choose(found, on);
  };
  switch (found.kind) {
    case "world":
      return (
        <Row
          icon={
            <Icon>
              <Globe size={18} />
            </Icon>
          }
          title={getStormWorldName(found.map.id, found.map.name)}
          detail="World"
          onClick={onClick}
        />
      );
    case "player":
      return (
        <Row
          icon={<Head player={found.player} />}
          title={found.player.name}
          detail={`Player, ${found.player.mapId === null ? "another world" : getStormWorldName(found.player.mapId)}`}
          onClick={onClick}
        />
      );
    case "place":
      return (
        <PlaceRow
          place={found.place}
          detail={found.badge}
          onChoose={on.onOpenPlace}
        />
      );
    case "coordinates":
      return (
        <Row
          icon={
            <Icon>
              <Hash size={18} />
            </Icon>
          }
          title={found.result.label}
          onClick={onClick}
        />
      );
    case "action":
      return <ActionRow action={found.action} />;
  }
}

export const keyOf = (found: Found): string => {
  switch (found.kind) {
    case "world":
      return `world:${found.map.id}`;
    case "player":
      return `player:${found.player.uuid}`;
    case "place":
      return `place:${found.place.setId}:${found.place.id}`;
    case "coordinates":
      return found.result.id;
    case "action":
      return `action:${found.action.id}`;
  }
};
