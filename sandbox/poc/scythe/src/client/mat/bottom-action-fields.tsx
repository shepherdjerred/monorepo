import { useState } from "react";
import { useBoardPicker } from "#client/app/board-interaction.ts";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import { getHexDef } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  allPiecesPlaced,
  bottomQuote,
  type UpgradePair,
} from "#engine/rules/mat-upgrades.ts";
import type {
  BottomActionId,
  RecruitBonusKind,
  StructureKind,
} from "#engine/types/state.ts";
import {
  BOTTOM_LABELS,
  BOTTOM_ACTIONS,
  RECRUIT_BONUSES,
  type BottomFieldProps,
} from "./mat-action-options.tsx";
import { useMatPiecePicker } from "./mat-pieces.tsx";
import { UpgradeSocketPicker } from "./upgrade-socket-picker.tsx";
function reward(p: BottomFieldProps) {
  const coins = bottomQuote(p.player, p.section, p.state.config).coinReward;
  return coins
    ? " · +" + String(coins) + (coins === 1 ? " coin" : " coins")
    : "";
}
function Upgrade(p: BottomFieldProps) {
  const [pair, setPair] = useState<UpgradePair | undefined>();
  return (
    <>
      <UpgradeSocketPicker
        player={p.player}
        config={p.state.config}
        pair={pair}
        onChange={setPair}
        enabled={!p.isMutating}
      />
      <button
        type="button"
        className="btn btn-primary"
        disabled={!pair || p.isMutating || !p.canPay}
        onClick={() => {
          if (pair)
            p.onCommand({
              type: "BOTTOM_UPGRADE",
              seatIndex: p.player.seatIndex,
              ...p.basePay,
              ...pair,
            });
        }}
      >
        Confirm upgrade{reward(p)}
      </button>
    </>
  );
}
type PlacementChoice = { key: string; label: string } & (
  | { type: "mech"; index: number }
  | { type: "structure"; kind: StructureKind }
);
function placementChoices(
  p: BottomFieldProps,
  deploy: boolean,
): PlacementChoice[] {
  if (deploy)
    return Object.values(p.state.units).flatMap((u) => {
      if (
        u.ownerSeat !== p.player.seatIndex ||
        u.kind !== "mech" ||
        u.location !== null ||
        u.mechIndex === null
      )
        return [];
      const label = FACTIONS[p.player.faction].mechAbilities[u.mechIndex];
      if (label === undefined) throw new Error("Mech ability missing");
      return [
        {
          key: "mech-" + String(u.mechIndex),
          label: label.replaceAll("_", " "),
          type: "mech",
          index: u.mechIndex,
        },
      ];
    });
  return Object.values(p.state.structures)
    .filter((s) => s.ownerSeat === p.player.seatIndex && s.location === null)
    .map((s) => ({
      key: "structure-" + s.kind,
      label: s.kind,
      type: "structure",
      kind: s.kind,
    }));
}
function placementPrompt(
  count: number,
  choice: PlacementChoice | undefined,
  sites: number,
  deploy: boolean,
) {
  if (count === 0) return "All pieces are on the map.";
  if (choice === undefined)
    return deploy
      ? "Choose a mech on your faction mat."
      : "Choose a structure on your player mat.";
  return sites === 0
    ? "No available placement territory."
    : "Place " + choice.label + " on a highlighted worker territory.";
}
function Placement({
  action,
  p,
}: {
  action: "deploy" | "build";
  p: BottomFieldProps;
}) {
  const [key, setKey] = useState<string | null>(null),
    [hex, setHex] = useState<string | null>(null);
  const triggerSfx = useTriggerSfx();
  const deploy = action === "deploy",
    options = placementChoices(p, deploy),
    choice = options.find((o) => o.key === key);
  const sites = deploy
    ? p.workerHexIds
    : p.workerHexIds.filter(
        (id) =>
          !["lake", "factory", "home"].includes(getHexDef(id).terrain) &&
          !Object.values(p.state.structures).some((s) => s.location === id),
      );
  useMatPiecePicker(
    choice !== undefined || p.isMutating
      ? null
      : {
          face: deploy ? "faction" : "player",
          eligible: options.map((o) => o.key),
          pick: setKey,
        },
  );
  useBoardPicker(
    choice === undefined || p.isMutating
      ? null
      : {
          label: deploy ? "Place your mech" : "Place your structure",
          eligibleHexIds: sites,
          selectedHexIds: hex === null ? [] : [hex],
          onPick: setHex,
          onCancel: () => {
            setHex(null);
          },
        },
  );
  const submit = () => {
    if (hex === null || choice === undefined) return;
    const payment = {
      seatIndex: p.player.seatIndex,
      ...p.basePay,
      targetHexId: hex,
    };
    if (choice.type === "mech") {
      triggerSfx("sfx_mech_deploy");
      p.onCommand({
        type: "BOTTOM_DEPLOY",
        ...payment,
        mechIndex: choice.index,
      });
    } else {
      triggerSfx("sfx_build_structure");
      p.onCommand({
        type: "BOTTOM_BUILD",
        ...payment,
        structureKind: choice.kind,
      });
    }
  };
  return (
    <div className="turn-actions">
      <p>{placementPrompt(options.length, choice, sites.length, deploy)}</p>
      {choice && (
        <button
          className="turn-link"
          type="button"
          onClick={() => {
            setKey(null);
            setHex(null);
          }}
        >
          Change piece
        </button>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={
          p.isMutating ||
          !p.canPay ||
          hex === null ||
          !sites.includes(hex) ||
          choice === undefined
        }
        onClick={submit}
      >
        Confirm {action}
        {reward(p)}
      </button>
    </div>
  );
}
function Enlist(p: BottomFieldProps) {
  const [bottom, setBottom] = useState<BottomActionId | null>(null),
    [bonus, setBonus] = useState<RecruitBonusKind | null>(null);
  const bottoms = BOTTOM_ACTIONS.filter(
    (b) => !p.player.enlistedBonuses.includes(b),
  );
  const bonuses = RECRUIT_BONUSES.filter(
    (b) => !p.player.recruitClaimedTypes.includes(b.kind),
  );
  const triggerSfx = useTriggerSfx();
  useMatPiecePicker(
    bonus || p.isMutating
      ? null
      : {
          face: bottom ? "faction" : "player",
          eligible: bottom
            ? bonuses.map((b) => "reward-" + b.kind)
            : bottoms.map((b) => "recruit-" + b),
          pick: (key) => {
            if (bottom)
              setBonus(
                bonuses.find((b) => "reward-" + b.kind === key)?.kind ?? null,
              );
            else setBottom(bottoms.find((b) => "recruit-" + b === key) ?? null);
          },
        },
  );
  return (
    <div className="turn-actions">
      <p>
        {bottom === null
          ? "Lift a recruit from the bottom of your player mat."
          : bonus === null
            ? "Place the recruit on a faction-mat bonus."
            : BOTTOM_LABELS[bottom] +
              " recruit · " +
              (bonuses.find((b) => b.kind === bonus)?.label ?? bonus)}
      </p>
      {bottom && (
        <button
          className="turn-link"
          type="button"
          onClick={() => {
            setBottom(null);
            setBonus(null);
          }}
        >
          Change recruit
        </button>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={!bottom || !bonus || p.isMutating || !p.canPay}
        onClick={() => {
          if (bottom && bonus) {
            triggerSfx("sfx_enlist");
            p.onCommand({
              type: "BOTTOM_ENLIST",
              seatIndex: p.player.seatIndex,
              ...p.basePay,
              enlistBottomAction: bottom,
              recruitBonusKind: bonus,
            });
          }
        }}
      >
        Confirm enlist{reward(p)}
      </button>
    </div>
  );
}
export function BottomFieldSwitch({
  action,
  fieldProps,
}: {
  action: BottomActionId;
  fieldProps: BottomFieldProps;
}) {
  const { player, state, onCommand, basePay, canPay, isMutating } = fieldProps;
  if (
    state.config.matRulesVersion !== 1 &&
    allPiecesPlaced(state, player, action)
  )
    return (
      <div className="turn-actions">
        <p>All pieces placed. You may still collect the printed rewards.</p>
        <button
          className="btn btn-primary"
          type="button"
          disabled={isMutating || !canPay}
          onClick={() => {
            onCommand({
              type: "BOTTOM_REWARDS_ONLY",
              seatIndex: player.seatIndex,
              ...basePay,
            });
          }}
        >
          Confirm {action}
          {reward(fieldProps)}
        </button>
      </div>
    );
  switch (action) {
    case "upgrade":
      return <Upgrade {...fieldProps} />;
    case "deploy":
    case "build":
      return <Placement action={action} p={fieldProps} />;
    case "enlist":
      return <Enlist {...fieldProps} />;
  }
}
