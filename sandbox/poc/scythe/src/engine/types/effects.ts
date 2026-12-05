export type ResourceType = "food" | "wood" | "metal" | "oil";

export type PlacementTarget = "characterHex" | "anyWorkerHex" | "controlledHex";

export type CostExpr =
  | { readonly kind: "free" }
  | { readonly kind: "coin"; readonly amount: number }
  | { readonly kind: "power"; readonly amount: number }
  | { readonly kind: "popularity"; readonly amount: number }
  | { readonly kind: "combatCard"; readonly amount: number }
  | {
      readonly kind: "resource";
      readonly resourceType: ResourceType | "any";
      readonly amount: number;
    }
  | { readonly kind: "all"; readonly costs: readonly CostExpr[] };

export type EffectExpr =
  | { readonly kind: "gainCoin"; readonly amount: number }
  | { readonly kind: "gainPower"; readonly amount: number }
  | { readonly kind: "gainPopularity"; readonly amount: number }
  | { readonly kind: "drawCombatCard"; readonly amount: number }
  | {
      readonly kind: "gainResource";
      readonly resourceType: ResourceType | "any";
      readonly amount: number;
      readonly placement: PlacementTarget;
    }
  | {
      readonly kind: "gainWorker";
      readonly amount: number;
      readonly placement: PlacementTarget;
    }
  | { readonly kind: "deployMech"; readonly placement: PlacementTarget }
  | { readonly kind: "buildStructure"; readonly placement: PlacementTarget }
  | { readonly kind: "enlistRecruit" }
  | { readonly kind: "upgrade" }
  | { readonly kind: "produceHexes"; readonly maxHexes: number }
  | { readonly kind: "sequence"; readonly effects: readonly EffectExpr[] };

export type EncounterOptionDef = {
  readonly optionIndex: 0 | 1 | 2;
  readonly label: string;
  readonly cost: CostExpr;
  readonly effect: EffectExpr;
};

export type EncounterCardDef = {
  readonly id: number;
  readonly title: string;
  readonly options: readonly [
    EncounterOptionDef,
    EncounterOptionDef,
    EncounterOptionDef,
  ];
};

export type FactoryCardDef = {
  readonly id: number;
  readonly label: string;
  readonly cost: CostExpr;
  readonly effect: EffectExpr;
};

export type ObjectiveEvaluation = {
  readonly satisfied: boolean;
  readonly current: number;
  readonly target: number;
  readonly summary: string;
};

export type StructureBonusId =
  | "adjacent_tunnels"
  | "adjacent_lakes"
  | "adjacent_encounters"
  | "on_tunnels"
  | "on_farms_tundras"
  | "inline_structures";
