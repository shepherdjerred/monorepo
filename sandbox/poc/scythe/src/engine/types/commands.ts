import { z } from "zod";
import type { ResourceType } from "#engine/types/effects.ts";

export const ResourceTypeSchema = z.enum(["food", "wood", "metal", "oil"]);

const upgradeSocketFields = {
  sourceSocket: z
    .enum(["move", "coin", "power", "card", "trade", "produce"])
    .optional(),
  destinationSocket: z.number().int().min(0).max(2).optional(),
};

const CargoLegSchema = z.object({
  toHexId: z.string(),
  carriedWorkerIds: z.array(z.string()).default([]),
  carriedResourceIds: z.array(z.string()).default([]),
});

export const MoveStepSchema = CargoLegSchema.extend({
  unitId: z.string(),
  via: z.array(CargoLegSchema).max(2).optional(),
});

export const EffectChoiceInputSchema = z.object({
  chosenResourceTypes: z.array(ResourceTypeSchema).default([]),
  chosenHexIds: z.array(z.string()).default([]),
  chosenMechIndex: z.number().int().min(0).max(3).optional(),
  chosenStructure: z.enum(["mill", "monument", "armory", "mine"]).optional(),
  chosenUpgradeTrack: z
    .object({
      topSectionIndex: z.number().int().min(0).max(3),
      bottomSectionIndex: z.number().int().min(0).max(3),
      ...upgradeSocketFields,
    })
    .optional(),
  chosenEnlistBottom: z
    .enum(["upgrade", "deploy", "build", "enlist"])
    .optional(),
  chosenRecruitBonus: z
    .enum(["power", "coin", "popularity", "combat_card"])
    .optional(),
  produceHexIds: z.array(z.string()).default([]),
});

export type EffectChoiceInput = z.infer<typeof EffectChoiceInputSchema>;

export const ScytheCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("PLACE_AUCTION_BID"),
    seatIndex: z.number().int().min(0).max(4),
    comboIndex: z.number().int().min(0).max(4),
    bidAmount: z.number().int().min(0).max(200),
  }),
  z.object({
    type: z.literal("CHOOSE_SECTION"),
    seatIndex: z.number().int().min(0).max(4),
    sectionIndex: z.union([
      z.literal(0),
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal("factory"),
    ]),
  }),
  z.object({
    type: z.literal("TOP_MOVE"),
    seatIndex: z.number().int().min(0).max(4),
    mode: z.enum(["move", "gain_coin"]),
    steps: z.array(MoveStepSchema).default([]),
  }),
  z.object({
    type: z.literal("TOP_BOLSTER"),
    seatIndex: z.number().int().min(0).max(4),
    choice: z.enum(["power", "combat_card"]),
  }),
  z.object({
    type: z.literal("TOP_TRADE"),
    seatIndex: z.number().int().min(0).max(4),
    choice: z.enum(["resources", "popularity"]),
    resourcePlacements: z
      .array(
        z.object({
          resourceType: ResourceTypeSchema,
          hexId: z.string(),
        }),
      )
      .default([]),
  }),
  z.object({
    type: z.literal("TOP_PRODUCE"),
    seatIndex: z.number().int().min(0).max(4),
    hexIds: z.array(z.string()),
    millHexResourceType: ResourceTypeSchema.optional(),
    useMill: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("TOP_FACTORY"),
    seatIndex: z.number().int().min(0).max(4),
    paidResourceIds: z.array(z.string()).default([]),
    paidCombatCardIds: z.array(z.number().int()).default([]),
    choices: EffectChoiceInputSchema.optional(),
  }),
  z.object({
    type: z.literal("SKIP_TOP_ROW"),
    seatIndex: z.number().int().min(0).max(4),
  }),
  z.object({
    type: z.literal("SELECT_COMBAT_HEX"),
    seatIndex: z.number().int().min(0).max(4),
    hexId: z.string(),
  }),
  z.object({
    type: z.literal("DECIDE_ARTILLERY"),
    seatIndex: z.number().int().min(0).max(4),
    useArtillery: z.boolean(),
  }),
  z.object({
    type: z.literal("SUBMIT_COMBAT_BID"),
    seatIndex: z.number().int().min(0).max(4),
    powerDial: z.number().int().min(0).max(7),
    combatCardIds: z.array(z.number().int()).default([]),
  }),
  z.object({
    type: z.literal("RESOLVE_ENCOUNTER"),
    seatIndex: z.number().int().min(0).max(4),
    optionIndex: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    paidResourceIds: z.array(z.string()).default([]),
    paidCombatCardIds: z.array(z.number().int()).default([]),
    choices: EffectChoiceInputSchema.optional(),
    finishPolaniaEncounter: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("FINISH_ENCOUNTER"),
    seatIndex: z.number().int().min(0).max(4),
  }),
  z.object({
    type: z.literal("CLAIM_FACTORY_CARD"),
    seatIndex: z.number().int().min(0).max(4),
    factoryCardId: z.number().int().min(1).max(18),
  }),
  z.object({
    type: z.literal("BOTTOM_REWARDS_ONLY"),
    seatIndex: z.number().int().min(0).max(4),
    paidResourceIds: z.array(z.string()),
    useCoercion: z.boolean().default(false),
    coercionCardId: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("BOTTOM_UPGRADE"),
    seatIndex: z.number().int().min(0).max(4),
    paidResourceIds: z.array(z.string()),
    useCoercion: z.boolean().default(false),
    coercionCardId: z.number().int().optional(),
    topSectionIndex: z.number().int().min(0).max(3),
    bottomSectionIndex: z.number().int().min(0).max(3),
    ...upgradeSocketFields,
  }),
  z.object({
    type: z.literal("BOTTOM_DEPLOY"),
    seatIndex: z.number().int().min(0).max(4),
    paidResourceIds: z.array(z.string()),
    useCoercion: z.boolean().default(false),
    coercionCardId: z.number().int().optional(),
    mechIndex: z.number().int().min(0).max(3),
    targetHexId: z.string(),
  }),
  z.object({
    type: z.literal("BOTTOM_BUILD"),
    seatIndex: z.number().int().min(0).max(4),
    paidResourceIds: z.array(z.string()),
    useCoercion: z.boolean().default(false),
    coercionCardId: z.number().int().optional(),
    structureKind: z.enum(["mill", "monument", "armory", "mine"]),
    targetHexId: z.string(),
  }),
  z.object({
    type: z.literal("BOTTOM_ENLIST"),
    seatIndex: z.number().int().min(0).max(4),
    paidResourceIds: z.array(z.string()),
    useCoercion: z.boolean().default(false),
    coercionCardId: z.number().int().optional(),
    enlistBottomAction: z.enum(["upgrade", "deploy", "build", "enlist"]),
    recruitBonusKind: z.enum(["power", "coin", "popularity", "combat_card"]),
  }),
  z.object({
    type: z.literal("BOTTOM_FACTORY_MOVE"),
    seatIndex: z.number().int().min(0).max(4),
    ...MoveStepSchema.shape,
  }),
  z.object({
    type: z.literal("CLAIM_OBJECTIVE"),
    seatIndex: z.number().int().min(0).max(4),
    objectiveId: z.number().int().min(1).max(23),
  }),
  z.object({
    type: z.literal("HAND_OFF_OVERLAP"),
    seatIndex: z.number().int().min(0).max(4),
  }),
  z.object({
    type: z.literal("END_TURN"),
    seatIndex: z.number().int().min(0).max(4),
  }),
]);

export type ScytheCommand = z.infer<typeof ScytheCommandSchema>;

export type CargoLeg = {
  readonly toHexId: string;
  readonly carriedWorkerIds: readonly string[];
  readonly carriedResourceIds: readonly string[];
};

export type MoveStepInput = CargoLeg & {
  readonly unitId: string;
  readonly via?: readonly CargoLeg[] | undefined;
};

export function moveStepCommand(step: MoveStepInput) {
  return MoveStepSchema.parse(step);
}

export type TradePlacementInput = {
  readonly resourceType: ResourceType;
  readonly hexId: string;
};
