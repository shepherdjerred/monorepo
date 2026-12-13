import { useId, useState, type ReactNode } from "react";
import { RotateCcw, Shield } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { StructureBonusTile } from "#client/board/structure-bonus-tile.tsx";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  getScoreInputs,
  projectScore,
  rankScoreInputs,
  POPULARITY_TIERS,
} from "#engine/rules/scoring.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import {
  fieldNames,
  fieldLimit,
  fieldValue,
  scenarioInputs,
  SCORE_FIELDS,
  type ScoreDraft,
  type ScoreField,
} from "./score-scenarios.ts";
import "#client/styles/score-calculator.css";

type Projection = ReturnType<typeof projectScore>;
function yieldText(
  field: ScoreField,
  score: Projection,
  current: Projection,
): string {
  const { rates, min, max } = POPULARITY_TIERS[score.popularityTier];
  switch (field) {
    case "popularity":
      return `Tier ${String(score.popularityTier + 1)} · ${String(min)}–${String(max)}`;
    case "coins":
      return score.auctionDeduction === 0
        ? ""
        : `−${String(score.auctionDeduction)} auction bid`;
    case "stars":
      return `${String(rates.perStar)} each · ${String(score.starCoins)} coins`;
    case "resources":
      return `${String(rates.perResourcePair)} per pair · ${String(score.resourceCoins)} coins`;
    case "otherTerritories":
      return `${String(score.territoriesCount)} × ${String(rates.perTerritory)} = ${String(score.territoryCoins)} coins`;
    case "bonusMatches":
      return score.structureBonusScore === current.structureBonusScore
        ? `${String(score.structureBonusScore)} bonus coins`
        : `${String(current.structureBonusScore)} → ${String(score.structureBonusScore)} bonus coins`;
  }
}
function ScoreCell({
  field,
  faction,
  raw,
  max,
  hint,
  onChange,
}: {
  field: ScoreField;
  faction: string;
  raw: string;
  max: number | undefined;
  hint: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const invalid = fieldValue(raw, max) === null;
  return (
    <td>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        step={1}
        aria-label={faction + " " + SCORE_FIELDS[field]}
        data-score-field={field}
        value={raw}
        aria-invalid={invalid}
        aria-describedby={id}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      <small id={id}>
        {invalid
          ? max === undefined
            ? "Enter a whole number ≥ 0"
            : `Enter 0–${String(max)}`
          : hint}
      </small>
    </td>
  );
}

export function ScoreCalculator({
  state,
}: {
  readonly state: ViewerGameState;
}) {
  const [drafts, setDrafts] = useState<Partial<Record<number, ScoreDraft>>>({});
  const [factory, setFactory] = useState<number | null | undefined>(undefined);
  const { getAssetUrl } = useAssets();
  const board = toBoardStateForMovement(state);
  const live = board.players.map((player) => ({
    player,
    inputs: getScoreInputs(board, player),
  }));
  const actualOwner =
    live.find((x) => x.inputs.controlsFactory)?.player.seatIndex ?? null;
  const owner = factory === undefined ? actualOwner : factory;
  const current = rankScoreInputs(board, live);
  const cols = live.map(({ player, inputs: actual }) => {
    const seat = player.seatIndex;
    const draft = drafts[seat] ?? {};
    const inputs = scenarioInputs(
      actual,
      draft,
      seat === owner,
      state.structureBonusId,
    );
    const score = inputs === null ? null : projectScore(board, inputs);
    const liveScore = current.find((c) => c.seatIndex === seat);
    if (!liveScore) throw new Error("Missing current score");
    return {
      player,
      seat,
      faction: FACTIONS[player.faction],
      draft,
      actual,
      inputs,
      score,
      liveScore,
    };
  });
  const positions = cols.flatMap((c) =>
    c.inputs === null ? [] : [{ player: c.player, inputs: c.inputs }],
  );
  const ranks =
    positions.length === cols.length ? rankScoreInputs(board, positions) : [];
  const changed =
    cols.some((c) =>
      fieldNames.some(
        (field) =>
          c.draft[field] !== undefined &&
          c.draft[field] !== String(c.actual[field]),
      ),
    ) || owner !== actualOwner;
  const row = (
    name: string,
    render: (c: (typeof cols)[number]) => ReactNode,
    className?: string,
  ) => (
    <tr className={className}>
      <th scope="row">{name}</th>
      {cols.map((c) => (
        <td key={c.seat}>{render(c)}</td>
      ))}
    </tr>
  );
  const updateCell = (
    seat: number,
    field: ScoreField,
    raw: string,
    actual: number,
  ) => {
    setDrafts((prev) => ({
      ...prev,
      [seat]: {
        ...prev[seat],
        [field]: raw === String(actual) ? undefined : raw,
      },
    }));
  };
  return (
    <section className="score-calculator" aria-label="Score calculator">
      <div className="score-toolbar">
        <label>
          Factory owner
          <select
            value={owner ?? ""}
            onChange={(e) => {
              const next =
                e.target.value === "" ? null : Number(e.target.value);
              setFactory(next === actualOwner ? undefined : next);
            }}
          >
            <option value="">Uncontrolled</option>
            {cols.map((c) => (
              <option key={c.seat} value={c.seat}>
                {c.faction.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="score-reset"
          disabled={!changed}
          onClick={() => {
            setDrafts({});
            setFactory(undefined);
          }}
        >
          <RotateCcw aria-hidden="true" />
          Reset all
        </button>
      </div>
      <div
        className="score-sheet-scroll"
        role="region"
        aria-label="Compare faction scores"
        tabIndex={0}
      >
        <table className="score-sheet">
          <caption className="visually-hidden">
            Current and hypothetical scores, by faction
          </caption>
          <thead>
            <tr>
              <th scope="col">Score sheet</th>
              {cols.map((c) => {
                const crest = getAssetUrl(
                  "factions/" + c.player.faction,
                  "standard",
                );
                return (
                  <th
                    scope="col"
                    key={c.seat}
                    style={{
                      borderBlockStart: "2px solid " + c.faction.colorHex,
                    }}
                  >
                    <b>
                      {crest === null ? (
                        <Shield aria-hidden="true" fill={c.faction.colorHex} />
                      ) : (
                        <img src={crest} alt="" />
                      )}{" "}
                      {c.faction.name}
                    </b>
                    <small>{c.player.displayName}</small>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {row("Current score", (c) => (
              <>
                {c.liveScore.totalScore}
                <small>Rank {c.liveScore.rank}</small>
              </>
            ))}
            {row(
              "What-if score",
              (c) => {
                const rank = ranks.find((r) => r.seatIndex === c.seat)?.rank;
                return (
                  <output aria-label={c.faction.name + " projected score"}>
                    {c.score?.totalScore ?? "—"}
                    {rank !== undefined && <small>Rank {rank}</small>}
                  </output>
                );
              },
              "score-projected",
            )}
            {row(
              "Change",
              (c) => {
                if (!c.score) return "—";
                const diff = c.score.totalScore - c.liveScore.totalScore;
                return (
                  <span className={diff > 0 ? "gain" : diff < 0 ? "loss" : ""}>
                    {diff > 0 ? "+" : diff < 0 ? "−" : ""}
                    {Math.abs(diff)}
                  </span>
                );
              },
              "score-difference",
            )}
            {fieldNames.map((field) => (
              <tr key={field}>
                <th scope="row">
                  {SCORE_FIELDS[field]}
                  {field === "otherTerritories" && (
                    <small>Factory adds 3</small>
                  )}
                </th>
                {cols.map((c) => (
                  <ScoreCell
                    key={c.seat}
                    field={field}
                    faction={c.faction.name}
                    max={fieldLimit(field, state.structureBonusId)}
                    raw={c.draft[field] ?? String(c.actual[field])}
                    hint={c.score ? yieldText(field, c.score, c.liveScore) : ""}
                    onChange={(value) => {
                      updateCell(c.seat, field, value, c.actual[field]);
                    }}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <StructureBonusTile state={state} />
    </section>
  );
}
