import { ruleLinks } from "#client/modals/rule-links.ts";
import type { CSSProperties, ReactNode } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { InspectTrigger, useInspection } from "#client/app/inspection.tsx";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
  type PlayerMatSectionDef,
} from "#engine/data/player-mats.ts";
import {
  availableUpgradeDestinations,
  topSocketOpen,
  TOP_SOCKETS,
  SOCKET_EFFECT,
  bottomQuote,
} from "#engine/rules/mat-upgrades.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import {
  TOP_LABELS,
  BOTTOM_LABELS,
  STRUCTURE_HINTS,
  ABILITY_HINTS,
  RECRUIT_BONUSES,
} from "./mat-action-options.tsx";
import { MatPiece, type MatPieceKind } from "./mat-board-glyphs.tsx";
import {
  COLUMN_EDGES,
  RECRUIT_X,
  COST_X,
  structureCenter,
  STRUCTURE_FOR,
  topCenter,
} from "./mat-layout.ts";
import { useMatTools, costKey, cubeKey } from "./mat-pieces.tsx";
import { pawnSection } from "./public-mat.ts";
type Props = {
  children?: ReactNode;
  state: ViewerGameState;
  player: ViewerPlayerState;
} & (
  | { readOnly: true }
  | {
      readOnly?: false;
      activeNumericSection: number | null;
      canSelect: boolean;
      canSwitch: boolean;
      isMutating: boolean;
      onChoose: (idx: 0 | 1 | 2 | 3) => void;
      onSwitch: (idx: 0 | 1 | 2 | 3) => void;
    }
);
type Spot = {
  key: string;
  x: number;
  y: number;
  size: number;
  label: string;
  detail: string;
  token?: MatPieceKind | undefined;
  glyph?: string;
};
function spotStyle(
  [x, y, w, h]: readonly [number, number, number, number],
  faction: boolean,
): CSSProperties {
  const width = faction ? 1446 : 1619,
    height = faction ? 522 : 638;
  return {
    left: String((x / width) * 100) + "%",
    top: String((y / height) * 100) + "%",
    width: String((w / width) * 100) + "%",
    height: String((h / height) * 100) + "%",
  };
}
function Slot({
  spot,
  faction,
  pieceFaction,
  locked,
}: {
  spot: Spot;
  faction: boolean;
  pieceFaction: ViewerPlayerState["faction"];
  locked: boolean;
}) {
  const { picker } = useMatTools();
  const inspect = useInspection();
  const canPick = !locked && picker?.eligible.includes(spot.key) === true;
  const entry = {
    title: spot.label,
    detail: spot.detail,
    links: ruleLinks(spot.label + " " + spot.detail),
  };
  const className =
    "physical-socket " +
    (canPick ? "pickable " : "") +
    (picker?.selected === spot.key ? "lifted " : "");
  const token = picker?.placed === spot.key ? "cube" : spot.token;
  const content = (
    <>
      {token === undefined ? (
        <i className="empty-socket">{spot.glyph}</i>
      ) : (
        <MatPiece kind={token} faction={pieceFaction} />
      )}
    </>
  );
  const style = spotStyle([spot.x, spot.y, spot.size, spot.size], faction);
  return canPick ? (
    <button
      type="button"
      className={className}
      style={style}
      aria-label={spot.label}
      onPointerDown={(e) => {
        inspect.hold(e, (anchor) => {
          inspect.inspect(entry, anchor);
        });
      }}
      onClick={() => {
        picker.pick(spot.key);
      }}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") inspect.preview(entry, e.currentTarget);
      }}
      onPointerLeave={inspect.exit}
    >
      {content}
    </button>
  ) : (
    <InspectTrigger
      entry={entry}
      aria-label={spot.label}
      className={className}
      style={style}
    >
      {content}
    </InspectTrigger>
  );
}
function sectionSpots(
  { state, player }: Props,
  sec: PlayerMatSectionDef,
): Spot[] {
  const idx = sec.sectionIndex,
    mat = player.playerMat;
  const top = TOP_SOCKETS[sec.top.action].map<Spot>((sourceSocket) => {
    const [x, y] = topCenter(mat, sourceSocket),
      opened = topSocketOpen(player, sec, sourceSocket, state.config);
    return {
      key: cubeKey({ topSectionIndex: idx, sourceSocket }),
      x,
      y,
      size: 48,
      label: SOCKET_EFFECT[sourceSocket],
      detail: opened
        ? "This benefit is uncovered."
        : "Move this cube to a bracketed red cost to uncover this benefit.",
      token: opened ? undefined : "cube",
    };
  });
  const open = availableUpgradeDestinations(player);
  const current = bottomQuote(player, sec, state.config),
    resource = BOTTOM_RESOURCE_COST_TYPE[current.action];
  const costs = (COST_X[mat][idx] ?? []).map<Spot>((x, destinationSocket) => {
    const key = costKey({ bottomSectionIndex: idx, destinationSocket });
    const vacant = open.some((d) => costKey(d) === key);
    return {
      key,
      x,
      y: 500,
      size: 48,
      label:
        (vacant ? "Reduce " : "Reduced ") +
        BOTTOM_LABELS[sec.bottom.action] +
        " cost",
      detail: vacant
        ? "Cover this space to pay " +
          String(current.cost - 1) +
          " " +
          resource +
          " instead of " +
          String(current.cost) +
          "."
        : "This cube is in place. The current cost is " +
          String(current.cost) +
          " " +
          resource +
          ".",
      token: vacant ? undefined : "cube",
    };
  });
  const structure = STRUCTURE_FOR[sec.top.action],
    [x, y] = structureCenter(mat, sec.top.action);
  const built = Object.values(state.structures).some(
    (s) =>
      s.ownerSeat === player.seatIndex &&
      s.kind === structure &&
      s.location !== null,
  );
  const enlisted = player.enlistedBonuses.includes(sec.bottom.action);
  const income = {
    upgrade: "power",
    deploy: "coin",
    build: "popularity",
    enlist: "combat card",
  }[sec.bottom.action];
  return [
    ...top,
    ...costs,
    {
      key: "structure-" + structure,
      x,
      y,
      size: 68,
      label: STRUCTURE_HINTS[structure].label,
      detail: STRUCTURE_HINTS[structure].hint,
      token: built ? undefined : structure,
    },
    {
      key: "recruit-" + sec.bottom.action,
      x: RECRUIT_X[idx],
      y: 567,
      size: 74,
      label: "Recruit from " + BOTTOM_LABELS[sec.bottom.action],
      detail:
        "Gain 1 " +
        income +
        " whenever you or a neighbor takes this bottom action.",
      token: enlisted ? undefined : "recruit",
    },
  ];
}
function workerSpots({ state, player }: Props): Spot[] {
  const deployed = Object.values(state.units).filter(
    (u) =>
      u.ownerSeat === player.seatIndex &&
      u.kind === "worker" &&
      u.location !== null,
  ).length;
  const [center] = topCenter(player.playerMat, "produce");
  return Array.from({ length: 6 }, (_, i) => ({
    key: "worker-" + String(i),
    x: center - 161 + i * 54,
    y: 64,
    size: 49,
    label: "Worker " + String(i + 3),
    detail:
      [
        "No additional production cost.",
        "Adds 1 power to production.",
        "No additional production cost.",
        "Adds 1 popularity to production.",
        "No additional production cost.",
        "Adds 1 coin to production.",
      ][i] ?? "",
    token: i + 3 > deployed ? "worker" : undefined,
  }));
}
function factionSpots({ state, player }: Props): Spot[] {
  const mechs = FACTIONS[player.faction].mechAbilities.map<Spot>(
    (ability, i) => {
      const deployed = Object.values(state.units).some(
        (u) =>
          u.ownerSeat === player.seatIndex &&
          u.kind === "mech" &&
          u.mechIndex === i &&
          u.location !== null,
      );
      return {
        key: "mech-" + String(i),
        x: 756 + i * 187,
        y: 372,
        size: 112,
        label: ability.replaceAll("_", " "),
        detail: ABILITY_HINTS[ability],
        token: deployed ? undefined : "mech",
      };
    },
  );
  const bonuses = RECRUIT_BONUSES.map<Spot>((bonus, i) => ({
    key: "reward-" + bonus.kind,
    x: 73 + i * 103,
    y: 418,
    size: 77,
    label: bonus.label,
    detail: "Gain this one-time bonus when you enlist.",
    token: player.recruitClaimedTypes.includes(bonus.kind)
      ? "recruit"
      : undefined,
  }));
  return [...mechs, ...bonuses];
}
function ColumnButton({
  props,
  sec,
}: {
  props: Props;
  sec: PlayerMatSectionDef;
}) {
  const { player } = props;
  const { picker } = useMatTools();
  const idx = sec.sectionIndex,
    selected = props.readOnly !== true && props.activeNumericSection === idx,
    repeat = player.lastSectionIndex === idx && player.faction !== "rusviet";
  const enabled =
    props.readOnly !== true &&
    !picker &&
    !props.isMutating &&
    !selected &&
    !repeat &&
    (props.canSelect || props.canSwitch);
  const start = COLUMN_EDGES[idx],
    end = COLUMN_EDGES[idx + 1] ?? 1600;
  const text =
    TOP_LABELS[sec.top.action] + " / " + BOTTOM_LABELS[sec.bottom.action];
  const pawn = pawnSection(props.state.turn, player);
  return (
    <div
      className={
        "physical-column" +
        (selected ? " selected" : "") +
        (repeat && props.readOnly !== true ? " blocked" : "")
      }
      style={{
        left: String((start / 1619) * 100) + "%",
        width: String(((end - start) / 1619) * 100) + "%",
      }}
    >
      {props.readOnly === true ? (
        <span className="physical-column-label">{text}</span>
      ) : (
        <button
          type="button"
          className="physical-column-choice"
          disabled={!enabled}
          aria-label={text}
          aria-pressed={selected}
          onClick={() => {
            if (props.canSwitch) props.onSwitch(idx);
            else props.onChoose(idx);
          }}
        >
          <span>
            {TOP_LABELS[sec.top.action]}
            <b>{BOTTOM_LABELS[sec.bottom.action]}</b>
          </span>
        </button>
      )}
      {pawn === idx && (
        <span
          role="img"
          aria-label={FACTIONS[player.faction].name + " action pawn"}
          className="phys-action-pawn"
        >
          <MatPiece kind="pawn" faction={player.faction} />
        </span>
      )}
    </div>
  );
}
export function MatPhysicalColumns(props: Props) {
  const { player } = props,
    { face } = useMatTools(),
    faction = face === "faction",
    { manifest } = useAssets();
  const matArt =
    manifest.assets[
      "physical_mats/" +
        face +
        "_" +
        (faction ? player.faction : player.playerMat)
    ];
  const url = matArt?.url ?? null;
  const mat = PLAYER_MATS[player.playerMat];
  const spots = faction
    ? factionSpots(props)
    : [
        ...mat.sections.flatMap((sec) => sectionSpots(props, sec)),
        ...workerSpots(props),
      ];
  const style: CSSProperties & { "--wood": string } = {
    "--wood": FACTIONS[player.faction].colorHex,
  };
  return (
    <div
      className={
        "printed-mat " +
        (faction ? "faction-face" : "player-face") +
        (url === null ? " schematic" : "")
      }
      style={style}
    >
      {url !== null && (
        <img
          className="printed-mat-art"
          src={url}
          srcSet={
            matArt?.standard
              ? matArt.standard.url +
                " " +
                String(matArt.standard.width) +
                "w, " +
                matArt.url +
                " " +
                String(matArt.width) +
                "w"
              : undefined
          }
          sizes="(min-width: 900px) 55vw, 95vw"
          alt={
            (faction ? FACTIONS[player.faction].name : mat.name) +
            " printed mat"
          }
        />
      )}
      {!faction &&
        mat.sections.map((sec) => (
          <ColumnButton key={sec.sectionIndex} props={props} sec={sec} />
        ))}
      {url === null && faction && (
        <span className="schematic-title">{FACTIONS[player.faction].name}</span>
      )}
      {faction && (
        <span
          className="faction-star-reserve"
          role="img"
          aria-label={String(6 - player.stars.length) + " stars in reserve"}
        >
          {Array.from({ length: 6 - player.stars.length }, (_, idx) => (
            <MatPiece kind="star" faction={player.faction} key={idx} />
          ))}
        </span>
      )}
      {spots.map((spot) => (
        <Slot
          key={spot.key}
          spot={spot}
          faction={faction}
          pieceFaction={player.faction}
          locked={props.readOnly === true || props.isMutating}
        />
      ))}
      {!faction && props.children}
      {url === null && <SchematicLabels spots={spots} faction={faction} />}
    </div>
  );
}
function SchematicLabels({
  spots,
  faction,
}: {
  spots: readonly Spot[];
  faction: boolean;
}): ReactNode {
  return spots
    .filter(
      (s) =>
        s.key.startsWith("cube-") ||
        s.key.startsWith("mech-") ||
        s.key.startsWith("reward-"),
    )
    .map((s) => (
      <span
        key={s.key}
        className="schematic-label"
        style={spotStyle(
          [s.x, s.y + s.size * 0.68, faction ? 145 : 100, 20],
          faction,
        )}
      >
        {s.key.startsWith("cube-") ? s.key.slice(5) : s.label}
      </span>
    ));
}
