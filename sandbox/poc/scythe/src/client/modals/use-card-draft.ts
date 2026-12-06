import { useState } from "react";
import { useBoardPicker } from "#client/app/board-interaction.ts";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import {
  getControlledHexIds,
  getControlledResources,
  getPlayerWorkerHexIds,
  getStructureOnHex,
} from "#engine/rules/control.ts";
import { canAffordCost } from "#engine/rules/effects.ts";
import { getHexDef } from "#engine/data/board.ts";
import type { ResourceEntity } from "#engine/types/state.ts";
import type { EffectChoiceInput } from "#engine/types/commands.ts";
import type {
  CostExpr,
  EffectExpr,
  ResourceType,
} from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import { flattenEffects } from "./card-effect-options.tsx";
function costs(cost: CostExpr): readonly CostExpr[] {
  return cost.kind === "all"
    ? cost.costs.flatMap((child) => costs(child))
    : [cost];
}
const initialChoices: EffectChoiceInput = {
  chosenResourceTypes: [],
  chosenHexIds: [],
  produceHexIds: [],
};
type MapTask = "pay" | "place" | "produce";

function cardRequirements(
  state: ViewerGameState,
  player: ViewerPlayerState,
  effect: EffectExpr,
  cost: CostExpr,
) {
  const board = toBoardStateForMovement(state);
  const effects = flattenEffects(effect),
    requirements = costs(cost);
  const resourceCost = requirements.find((c) => c.kind === "resource");
  const cardCost =
    requirements.find((c) => c.kind === "combatCard")?.amount ?? 0;
  const placement = effects.find(
    (e) => "placement" in e && e.placement !== "characterHex",
  );
  const workers = getPlayerWorkerHexIds(board, player.seatIndex);
  const build =
    effects.some((e) => e.kind === "buildStructure") &&
    Object.values(state.structures).some(
      (s) => s.ownerSeat === player.seatIndex && s.location === null,
    );
  const targetHexes = (
    placement &&
    "placement" in placement &&
    placement.placement === "controlledHex"
      ? getControlledHexIds(board, player.seatIndex)
      : workers
  ).filter((hex) => !build || !getStructureOnHex(board, hex));
  const produce = effects.find((e) => e.kind === "produceHexes");
  const initialTask: MapTask | null = resourceCost
    ? "pay"
    : placement
      ? "place"
      : produce
        ? "produce"
        : null;

  return {
    board,
    effects,
    resourceCost,
    cardCost,
    placement,
    workers,
    targetHexes,
    produce,
    initialTask,
  };
}

type BoardDraftParams = {
  task: MapTask | null;
  docked: boolean;
  isMutating: boolean;
  eligibleSupply: readonly ResourceEntity[];
  supply: readonly ResourceEntity[];
  effectivePaid: readonly string[];
  remaining: number;
  produce: Extract<EffectExpr, { kind: "produceHexes" }> | undefined;
  produceHexes: readonly string[];
  selectedPlace: readonly string[];
  selectedProduce: readonly string[];
  targetHexes: readonly string[];
  choices: EffectChoiceInput;
  setChoices: (v: EffectChoiceInput) => void;
  setPaid: (v: readonly string[]) => void;
  setDocked: (v: boolean) => void;
};
function pickCardHex(p: BoardDraftParams, id: string) {
  const {
    task,
    eligibleSupply,
    effectivePaid,
    remaining,
    setPaid,
    setChoices,
    choices,
    produce,
    selectedProduce,
  } = p;
  if (task === "pay") {
    const add = eligibleSupply
      .filter((r) => r.hexId === id && !effectivePaid.includes(r.id))
      .slice(0, remaining)
      .map((r) => r.id);
    setPaid([...effectivePaid, ...add]);
  } else if (task === "place") setChoices({ ...choices, chosenHexIds: [id] });
  else if (task === "produce" && produce)
    setChoices({
      ...choices,
      produceHexIds: selectedProduce.includes(id)
        ? selectedProduce.filter((h) => h !== id)
        : [...selectedProduce, id].slice(0, produce.maxHexes),
    });
}
function useCardBoardPicker(p: BoardDraftParams) {
  const {
    task,
    docked,
    isMutating,
    eligibleSupply,
    supply,
    effectivePaid,
    produceHexes,
    selectedPlace,
    selectedProduce,
    targetHexes,
    setPaid,
    setDocked,
  } = p;
  const active =
    task === "pay"
      ? [...new Set(eligibleSupply.map((r) => r.hexId))]
      : task === "produce"
        ? produceHexes
        : targetHexes;
  const counts: Record<string, string> = {};
  for (const r of supply.filter((item) => effectivePaid.includes(item.id)))
    counts[r.hexId] = String(Number(counts[r.hexId] ?? "0") + 1);
  useBoardPicker(
    !isMutating && task && docked
      ? {
          priority: 10,
          label: {
            pay: "Choose a resource stack",
            place: "Choose a placement territory",
            produce: "Choose production territories",
          }[task],
          eligibleHexIds: active,
          selectedHexIds:
            task === "pay"
              ? Object.keys(counts)
              : task === "produce"
                ? selectedProduce
                : selectedPlace,
          ...(task === "pay"
            ? {
                badges: counts,
                onDecrease: (id: string) => {
                  const remove = supply.find(
                    (r) => r.hexId === id && effectivePaid.includes(r.id),
                  );
                  if (remove)
                    setPaid(effectivePaid.filter((i) => i !== remove.id));
                },
              }
            : {}),
          onPick: (id) => {
            pickCardHex(p, id);
          },
          onCancel: () => {
            setDocked(false);
          },
        }
      : null,
  );
}
export function useCardDraft({
  state,
  player,
  effect,
  cost,
  isMutating,
}: {
  state: ViewerGameState;
  player: ViewerPlayerState;
  effect: EffectExpr;
  cost: CostExpr;
  isMutating: boolean;
}) {
  const {
    board,
    effects,
    resourceCost,
    cardCost,
    placement,
    workers,
    targetHexes,
    produce,
    initialTask,
  } = cardRequirements(state, player, effect, cost);
  const [task, setTask] = useState<MapTask | null>(initialTask);
  const [docked, setDocked] = useState(initialTask !== null);
  const [paid, setPaid] = useState<readonly string[]>([]);
  const [cards, setCards] = useState<readonly number[]>([]);
  const [resourceType, setResourceType] = useState<ResourceType | null>(null);
  const [choices, setChoices] = useState<EffectChoiceInput>(initialChoices);
  const supply = getControlledResources(board, player.seatIndex).filter(
    (r) =>
      resourceCost?.resourceType === "any" ||
      r.type === resourceCost?.resourceType,
  );
  const effectivePaid = paid.filter((id) => supply.some((r) => r.id === id));
  const effectiveCards = cards.filter(
    (id) => player.secretCombatCardIds?.includes(id) === true,
  );
  const remaining = (resourceCost?.amount ?? 0) - effectivePaid.length;
  const eligibleSupply = supply.filter(
    (r) => !resourceType || r.type === resourceType,
  );
  const selectedPlace = choices.chosenHexIds.filter((id) =>
    targetHexes.includes(id),
  );
  const produceHexes = workers.filter(
    (id) => !["home", "lake", "factory"].includes(getHexDef(id).terrain),
  );
  const selectedProduce = choices.produceHexIds.filter((id) =>
    produceHexes.includes(id),
  );
  const chooseTask = (next: MapTask | null) => {
    setTask(next);
    setDocked(true);
  };
  useCardBoardPicker({
    task,
    docked,
    isMutating,
    eligibleSupply,
    supply,
    effectivePaid,
    remaining,
    produce,
    produceHexes,
    selectedPlace,
    selectedProduce,
    targetHexes,
    choices,
    setChoices,
    setPaid,
    setDocked,
  });
  const ready =
    canAffordCost(board, player.seatIndex, cost) &&
    remaining === 0 &&
    effectiveCards.length === cardCost &&
    (!placement || selectedPlace.length > 0) &&
    (!produce || selectedProduce.length > 0) &&
    (!effects.some((e) => e.kind === "upgrade") ||
      player.upgradesDone.length === 6 ||
      (choices.chosenUpgradeTrack?.sourceSocket !== undefined &&
        choices.chosenUpgradeTrack.destinationSocket !== undefined));

  return {
    effects,
    resourceCost,
    cardCost,
    placement,
    produce,
    initialTask,
    docked,
    setDocked,
    chooseTask,
    task,
    resourceType,
    setResourceType,
    supply,
    effectivePaid,
    effectiveCards,
    setCards,
    choices,
    setChoices,
    selectedPlace,
    selectedProduce,
    ready,
    payment: {
      paidResourceIds: effectivePaid,
      paidCombatCardIds: effectiveCards,
      choices: {
        ...choices,
        chosenHexIds: selectedPlace,
        produceHexIds: selectedProduce,
      },
    },
  };
}
