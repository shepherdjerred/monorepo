import { z } from "zod";
import { TraversalCapabilities as HealthCapabilities } from "#maps/traversal-capabilities.ts";

export const healthNutrition = {
  foodLevel: z.number().int().min(0).max(20),
  saturation: z.number().min(0).max(20),
  difficulty: z.enum(["PEACEFUL", "EASY", "NORMAL", "HARD"]),
};

const tick = z.number().int().nonnegative();
const expiry = z.number().int().min(-1);
const point = z.tuple([z.number(), z.number(), z.number()]);
export const HealthSample = z.strictObject({
  sequence: tick,
  serverTick: tick,
  match: z.uuid(),
  body: z.uuid(),
  world: z.uuid(),
  kit: z.string().min(1),
  alive: z.boolean(),
  health: z.number().nonnegative(),
  absorption: z.number().nonnegative(),
  maxHealth: z.number().positive(),
  lastHurtTick: expiry,
  position: point,
  velocity: point,
  onGround: z.boolean(),
  fallDistance: z.number().nonnegative(),
  noDamageTicks: tick,
  sprinting: z.boolean(),
  inWater: z.boolean(),
  ...healthNutrition,
  traversal: HealthCapabilities,
});
export const HealthFall = z.strictObject({
  sequence: tick,
  eventTick: tick,
  observedTick: tick,
  predictionSequence: tick,
  cancelled: z.boolean(),
  damage: z.number().nonnegative(),
  before: z.number().nonnegative(),
  after: z.number().nonnegative(),
  beforeAbsorption: z.number().nonnegative(),
  afterAbsorption: z.number().nonnegative(),
  fallDistance: z.number().nonnegative(),
  noDamageTicks: tick,
  snapshotHealth: z.number().nonnegative(),
  hurtTick: expiry,
});
export const HealthSetup = z.strictObject({
  sequence: tick,
  serverTick: tick,
  kind: z.string().min(1),
  details: z.record(z.string(), z.string()),
});
export const HealthRegain = z.strictObject({
  sequence: tick,
  eventTick: tick,
  observedTick: tick,
  sourceSequence: tick,
  resultSequence: tick,
  reason: z.string().regex(/^[A-Z][A-Z_]+$/u),
  amount: z.number().nonnegative(),
  cancelled: z.boolean(),
  before: z.number().nonnegative(),
  after: z.number().nonnegative(),
  ...healthNutrition,
});
export const HealthPrediction = z.strictObject({
  sequence: tick,
  serverTick: tick,
  sourceSequence: tick,
  arrivalTick: tick,
  damage: z.number().int().nonnegative(),
  effectiveHealth: z.number().nonnegative(),
  affordable: z.boolean(),
  noSprint: z.boolean(),
  waypoint: point,
  fallDistance: z.number().nonnegative(),
});
export const HealthStatus = z.strictObject({
  version: z.literal(3),
  kind: z.literal("controlled-route-diagnostic"),
  humanDemonstration: z.literal(false),
  scenario: z.string(),
  state: z.enum(["idle", "bound", "observing", "refused", "closed", "failed"]),
  match: z.string(),
  body: z.string(),
  world: z.string(),
  samples: z.array(HealthSample),
  falls: z.array(HealthFall),
  setups: z.array(HealthSetup),
  predictions: z.array(HealthPrediction),
  regains: z.array(HealthRegain),
});
