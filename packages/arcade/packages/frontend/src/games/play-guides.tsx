import { useId, useState } from "react";
import { characterName, vehicleName } from "@arcade/common/metadata.ts";
import type { FightState, RaceState } from "@arcade/common/telemetry.ts";
import type { GameRoomModel } from "#src/room.tsx";
import { useBindingLabels } from "#src/input/profiles.ts";
import { meleeGuides } from "./melee-guides.ts";
import { brawlGuides } from "./brawl-guides.ts";
import type { FighterGuide, PracticeMove } from "./fighter-guide-types.ts";
import "./play-guides.css";

type SmashGame = "melee" | "brawl";
type LabelBindings = (action: string) => string | undefined;
type Inputs = readonly (readonly string[])[];
type Move = readonly [name: string, inputs: Inputs];

const buttonLabels: Readonly<Record<string, string>> = {
  a: "A",
  b: "B",
  r: "R",
  z: "Z",
  x: "X",
  y: "Y",
  up: "D-pad up",
  down: "D-pad down",
  left: "D-pad left",
  right: "D-pad right",
  "stick-up": "Stick up",
  "stick-down": "Stick down",
  "stick-left": "Stick left",
  "stick-right": "Stick right",
  "c-stick-up": "C-stick up",
  "c-stick-down": "C-stick down",
  "c-stick-left": "C-stick left",
  "c-stick-right": "C-stick right",
};

const side = ["stick-left", "stick-right"];
const cSide = ["c-stick-left", "c-stick-right"];
const practiceMoves: Readonly<Record<PracticeMove, Move>> = {
  neutralSpecial: ["Neutral special", [["b"]]],
  sideSpecial: ["Side special", [side, ["b"]]],
  upSpecial: ["Up special", [["stick-up"], ["b"]]],
  downSpecial: ["Down special", [["stick-down"], ["b"]]],
  jump: ["Jump", [["x", "y"]]],
  jab: ["Jab (standing)", [["a"]]],
  grab: ["Grab (grounded)", [["z"]]],
  forwardTilt: ["Forward tilt (angle the stick gently)", [side, ["a"]]],
  upTilt: ["Up tilt (angle the stick gently)", [["stick-up"], ["a"]]],
  downTilt: ["Down tilt (angle the stick gently)", [["stick-down"], ["a"]]],
  forwardSmash: ["Forward smash (grounded)", [cSide]],
  upSmash: ["Up smash (grounded)", [["c-stick-up"]]],
  downSmash: ["Down smash (grounded)", [["c-stick-down"]]],
  dashAttack: ["Dash attack (press A while running)", [side, ["a"]]],
  neutralAir: ["Neutral air (in the air)", [["a"]]],
  forwardAir: ["Forward air (toward the opponent)", [side, ["a"]]],
  backAir: ["Back air (behind you)", [side, ["a"]]],
  upAir: ["Up air (in the air)", [["stick-up"], ["a"]]],
  downAir: ["Down air (in the air)", [["stick-down"], ["a"]]],
  upThrow: ["Up throw (while holding an opponent)", [["stick-up"]]],
  downThrow: ["Down throw (while holding an opponent)", [["stick-down"]]],
  forwardThrow: ["Forward throw (while holding an opponent)", [side]],
  backThrow: ["Back throw (while holding an opponent)", [side]],
};

const specials = [
  "neutralSpecial",
  "sideSpecial",
  "upSpecial",
  "downSpecial",
] as const;

const guidebooks: Record<
  SmashGame,
  Readonly<Partial<Record<number, FighterGuide>>>
> = {
  melee: meleeGuides,
  brawl: brawlGuides,
};

export function fighterRoster(gameId: SmashGame) {
  return Object.keys(guidebooks[gameId])
    .map(Number)
    .filter((id) => gameId !== "brawl" || id < 44)
    .map((id) => ({ id, name: characterName(gameId, id) }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

export function getLiveGuide(
  gameId: SmashGame,
  state: FightState | undefined,
  seat: number | null,
): number | null {
  if (
    seat === null ||
    (state?.phase !== "playing" && state?.phase !== "sudden-death")
  ) {
    return null;
  }
  const id = state.fighters.find(
    (fighter) => fighter.seat === seat && fighter.human,
  )?.activeCharacterId;
  return id == null || guidebooks[gameId][id] === undefined ? null : id;
}

export function FighterGuidePanel({
  model,
  gameId,
}: {
  readonly model: GameRoomModel;
  readonly gameId: SmashGame;
}) {
  const picker = useId();
  const labelBindings = useBindingLabels(gameId);
  const [selected, setSelected] = useState<number | null>(null);
  const state = model.room?.state;
  const seat = model.access?.canPlay === true ? model.access.seat : null;
  const liveId = getLiveGuide(
    gameId,
    state?.family === "fighting" ? state : undefined,
    seat,
  );
  const id = liveId ?? selected;
  const guide = id === null ? undefined : guidebooks[gameId][id];
  const title = id === null ? null : characterName(gameId, id);

  return (
    <details className="panel play-guide">
      <summary>Moves &amp; combos{title === null ? "" : ` · ${title}`}</summary>
      {liveId === null ? (
        <div className="guide-picker">
          <label htmlFor={picker}>Choose a fighter</label>
          <select
            id={picker}
            value={selected ?? ""}
            onChange={(event) => {
              setSelected(
                event.currentTarget.value === ""
                  ? null
                  : Number(event.currentTarget.value),
              );
            }}
          >
            <option value="">Select from the roster</option>
            {fighterRoster(gameId).map((fighter) => (
              <option key={fighter.id} value={fighter.id}>
                {fighter.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="guide-context">
          Playing as {title} · P{(seat ?? 0) + 1}
        </p>
      )}
      {guide && (
        <>
          <h2>Special moves</h2>
          <dl className="guide-moves">
            {specials.map((key, index) => (
              <div key={key}>
                <dt>{guide.specials[index]}</dt>
                <dd>
                  <span>{practiceMoves[key][0]}</span>
                  <GuideBindings
                    inputs={practiceMoves[key][1]}
                    describe={labelBindings}
                  />
                </dd>
              </div>
            ))}
          </dl>
          <h2>Recovery</h2>
          <p>{guide.recovery}</p>
          <h2>Sequences to practice</h2>
          <ul className="guide-sequences">
            {guide.sequences.map(([first, next, situation]) => (
              <li key={situation}>
                <ol>
                  {[first, next].map((move, index) => (
                    <li key={`${move}-${String(index)}`}>
                      <strong>{practiceMoves[move][0]}</strong>
                      <GuideBindings
                        inputs={practiceMoves[move][1]}
                        describe={labelBindings}
                      />
                    </li>
                  ))}
                </ol>
                <p>{situation}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}

function GuideBindings({
  inputs,
  describe,
}: {
  readonly inputs: Inputs;
  readonly describe: LabelBindings;
}) {
  const consoleLabels = inputs.map((group) =>
    group.map((action) => buttonLabels[action]).join(" / "),
  );
  const customLabels = inputs.map((group) =>
    [
      ...new Set(
        group
          .map((action) => describe(action))
          .filter((label) => label !== undefined),
      ),
    ].join(" / "),
  );
  return (
    <span className="guide-binding">
      <kbd>{consoleLabels.join(" + ")}</kbd>
      {customLabels.every(Boolean) && (
        <small>Your bindings · {customLabels.join(" + ")}</small>
      )}
    </span>
  );
}

const insideDriftBikes = new Set([21, 22, 23, 27, 30, 31, 32, 33, 34]);
const lightweightDrivers = new Set([
  1, 4, 5, 6, 8, 12, 13, 14, 24, 25, 26, 27, 28, 29, 43,
]);
const heavyweightDrivers = new Set([
  2, 3, 9, 11, 19, 21, 22, 23, 36, 37, 38, 39, 40, 41, 44, 47,
]);

function driverTip(id: number) {
  if (lightweightDrivers.has(id)) {
    return "Lightweight. Favor clean exits and avoid getting squeezed between heavier racers.";
  }
  if (heavyweightDrivers.has(id)) {
    return "Heavyweight. Carry speed through exits and leave room to recover before the next turn.";
  }
  return "Mediumweight. Establish a consistent drift line before using boosts to tighten your route.";
}

export function wiiVehicleTip(id: number | null) {
  if (id === null)
    return "Manual drift builds a mini-turbo. Release once the sparks show.";
  if (id < 18) {
    return "Kart. In Manual drift, hold a safe turn through blue sparks to reach the stronger orange boost.";
  }
  if (insideDriftBikes.has(id)) {
    return "Inside-drift bike. The bike turns into the corner quickly after the hop, so aim slightly wider on entry.";
  }
  return "Outside-drift bike. Allow room for the bike to swing wide at the start of a drift.";
}

function currentRacer(state: RaceState | undefined, seat: number | null) {
  return seat === null ||
    (state?.phase !== "staging" && state?.phase !== "racing")
    ? undefined
    : state.racers.find((racer) => racer.seat === seat && racer.human);
}

export function WiiDrivingGuide({ model }: { readonly model: GameRoomModel }) {
  const describe = useBindingLabels("mkwii");
  const state = model.room?.state;
  const racer = currentRacer(
    state?.family === "racing" ? state : undefined,
    model.access?.canPlay === true ? model.access.seat : null,
  );
  const vehicle = racer?.vehicleId ?? null;
  const bike = vehicle !== null && vehicle >= 18;
  return (
    <details className="panel play-guide">
      <summary>Driving guide</summary>
      {racer && (
        <p className="guide-context">
          {characterName("mkwii", racer.characterId)}
          {vehicle === null ? "" : ` · ${vehicleName(vehicle)}`}
        </p>
      )}
      {racer && <p>{driverTip(racer.characterId)}</p>}
      <dl className="guide-moves">
        <div>
          <dt>Rocket start</dt>
          <dd>
            Hold accelerate shortly after the countdown shows 2.
            <GuideBindings inputs={[["a"]]} describe={describe} />
          </dd>
        </div>
        <div>
          <dt>Drift and boost</dt>
          <dd>
            {wiiVehicleTip(vehicle)}
            <GuideBindings inputs={[side, ["r", "b"]]} describe={describe} />
          </dd>
        </div>
        <div>
          <dt>Trick boost</dt>
          <dd>
            Tap a D-pad direction as you leave a ramp for a landing boost.
            <GuideBindings
              inputs={[["up", "down", "left", "right"]]}
              describe={describe}
            />
          </dd>
        </div>
        {(bike || vehicle === null) && (
          <div>
            <dt>Wheelie on a bike</dt>
            <dd>
              Start on a straight with D-pad up. End with D-pad down before
              turning.
              <GuideBindings inputs={[["up", "down"]]} describe={describe} />
            </dd>
          </div>
        )}
      </dl>
    </details>
  );
}
