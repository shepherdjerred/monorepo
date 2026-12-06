import { useState, type ReactElement } from "react";
import { FACTIONS } from "#engine/data/factions.ts";
import { UpgradeSocketPicker } from "#client/mat/upgrade-socket-picker.tsx";
import { availableUpgradeSources } from "#engine/rules/mat-upgrades.ts";
import type { EffectChoiceInput } from "#engine/types/commands.ts";
import type { EffectExpr } from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";

export function flattenEffects(effect: EffectExpr): readonly EffectExpr[] {
  return effect.kind === "sequence"
    ? effect.effects.flatMap((child) => flattenEffects(child))
    : [effect];
}

function Choice<T extends string | number>({
  label,
  values,
  selected,
  onChange,
}: {
  label: string;
  values: readonly { id: T; name: string }[];
  selected: T | undefined;
  onChange: (value: T) => void;
}): ReactElement | null {
  if (values.length === 0) return null;
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className="field-picks">
        {values.map((v) => (
          <button
            type="button"
            key={v.id}
            aria-pressed={
              selected === v.id ||
              (selected === undefined && values[0]?.id === v.id)
            }
            onClick={() => {
              onChange(v.id);
            }}
          >
            {v.name}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function CardEffectOptions({
  effects,
  state,
  player,
  choices,
  onChange,
  onRequestMat,
  matActive,
}: {
  effects: readonly EffectExpr[];
  state: ViewerGameState;
  player: ViewerPlayerState;
  choices: EffectChoiceInput;
  onChange: (draft: EffectChoiceInput) => void;
  onRequestMat: () => void;
  matActive: boolean;
}): ReactElement {
  const [picking, setPicking] = useState(false);
  const needs = (kind: EffectExpr["kind"]) =>
    effects.some((e) => e.kind === kind);
  const mechs = Object.values(state.units).flatMap((u) =>
    u.kind === "mech" &&
    u.ownerSeat === player.seatIndex &&
    u.location === null &&
    u.mechIndex !== null
      ? [
          {
            id: u.mechIndex,
            name: FACTIONS[player.faction].mechAbilities[u.mechIndex] ?? "Mech",
          },
        ]
      : [],
  );
  const structures = Object.values(state.structures)
    .filter((s) => s.ownerSeat === player.seatIndex && s.location === null)
    .map((s) => ({ id: s.kind, name: s.kind }));
  const enlist = (["upgrade", "deploy", "build", "enlist"] as const)
    .filter((id) => !player.enlistedBonuses.includes(id))
    .map((id) => ({ id, name: id }));
  const bonus = (["power", "coin", "popularity", "combat_card"] as const)
    .filter((id) => !player.recruitClaimedTypes.includes(id))
    .map((id) => ({ id, name: id.replace("_", " ") }));
  const anyResource = effects.find(
    (e) => e.kind === "gainResource" && e.resourceType === "any",
  );
  return (
    <>
      {anyResource?.kind === "gainResource"
        ? Array.from({ length: anyResource.amount }, (_, i) => (
            <Choice
              key={i}
              label={`Resource ${String(i + 1)}`}
              values={(["food", "wood", "metal", "oil"] as const).map((id) => ({
                id,
                name: id === "food" ? "Grain" : id,
              }))}
              selected={choices.chosenResourceTypes[i] ?? "food"}
              onChange={(id) => {
                onChange({
                  ...choices,
                  chosenResourceTypes: Array.from(
                    { length: anyResource.amount },
                    (_item, idx) =>
                      idx === i
                        ? id
                        : (choices.chosenResourceTypes[idx] ?? "food"),
                  ),
                });
              }}
            />
          ))
        : null}
      {needs("deployMech") ? (
        <Choice
          label="Mech ability"
          values={mechs}
          selected={choices.chosenMechIndex}
          onChange={(id) => {
            onChange({ ...choices, chosenMechIndex: id });
          }}
        />
      ) : null}
      {needs("buildStructure") ? (
        <Choice
          label="Structure"
          values={structures}
          selected={choices.chosenStructure}
          onChange={(id) => {
            onChange({ ...choices, chosenStructure: id });
          }}
        />
      ) : null}
      {needs("upgrade") &&
      availableUpgradeSources(player, state.config).length > 0 ? (
        picking ? (
          <UpgradeSocketPicker
            enabled={matActive}
            player={player}
            config={state.config}
            pair={choices.chosenUpgradeTrack}
            onChange={(pair) => {
              onChange({ ...choices, chosenUpgradeTrack: pair });
            }}
          />
        ) : (
          <button
            type="button"
            className="card-option"
            onClick={() => {
              onRequestMat();
              setPicking(true);
            }}
          >
            Choose cube on player mat
          </button>
        )
      ) : null}
      {needs("enlistRecruit") ? (
        <>
          <Choice
            label="Recruit slot"
            values={enlist}
            selected={choices.chosenEnlistBottom}
            onChange={(id) => {
              onChange({ ...choices, chosenEnlistBottom: id });
            }}
          />
          <Choice
            label="Recruit reward"
            values={bonus}
            selected={choices.chosenRecruitBonus}
            onChange={(id) => {
              onChange({ ...choices, chosenRecruitBonus: id });
            }}
          />
        </>
      ) : null}
    </>
  );
}
