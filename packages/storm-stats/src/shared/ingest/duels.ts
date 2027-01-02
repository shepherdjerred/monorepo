import { z } from "zod";
import {
  BoundedNameSchema,
  IsoTimestampSchema,
  NonNegIntSchema,
  PlayerUuidSchema,
  UuidSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

const Team = z.enum(["red", "blue"]);
const Outcome = z.enum(["red", "blue", "draw"]);
const Label = z.string().min(1).max(128);
const Metrics = z.record(
  z.string().regex(/^[a-zA-Z]\w{0,63}$/u),
  z.number().nonnegative(),
);
const Fighter = z.strictObject({
  uuid: PlayerUuidSchema,
  name: BoundedNameSchema,
  team: Team,
  stats: Metrics,
});
const Moment = z.strictObject({
  ms: NonNegIntSchema,
  round: NonNegIntSchema,
  kind: Label,
  actor: PlayerUuidSchema.optional(),
  target: PlayerUuidSchema.optional(),
  item: z.string().max(128).optional(),
  value: z.number().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  z: z.number().optional(),
});
export const DuelSummarySchema = z.strictObject({
  court: z.enum(["the-pit", "copper-gulch", "fort-ember"]),
  format: z.enum(["1v1", "2v2"]),
  gear: z.enum(["fair", "byo", "custom"]),
  kit: Label,
  host: PlayerUuidSchema,
  startedAt: NonNegIntSchema,
  durationMs: NonNegIntSchema,
  red: NonNegIntSchema,
  blue: NonNegIntSchema,
  winner: Outcome,
  reason: Label,
  rules: z
    .record(Label, z.string().max(128))
    .refine((r) => r["visibility"] === "public"),
  players: z.array(Fighter).min(2).max(4),
  spectators: NonNegIntSchema,
  peakSpectators: NonNegIntSchema,
  rounds: z.array(
    z.strictObject({
      round: NonNegIntSchema,
      winner: Outcome,
      durationMs: NonNegIntSchema,
    }),
  ),
});
const Moments = z.array(Moment).max(4000);
export const DuelEventSchema = z
  .strictObject({
    type: z.literal("duel_match_completed"),
    eventId: UuidSchema,
    occurredAt: IsoTimestampSchema,
    match: DuelSummarySchema.extend({ events: Moments }),
  })
  .refine(({ match }) => {
    const ids = new Set(match.players.map((p) => p.uuid));
    const size = match.format === "1v1" ? 1 : 2;
    return (
      ids.size === size * 2 &&
      ids.has(match.host) &&
      Team.options.every(
        (team) => match.players.filter((p) => p.team === team).length === size,
      ) &&
      match.events.every(
        (e) =>
          (e.actor === undefined || ids.has(e.actor)) &&
          (e.target === undefined || ids.has(e.target)),
      )
    );
  }, "Duel participants must form two complete teams and own all events");
export const DuelQuerySchema = z
  .strictObject({
    court: DuelSummarySchema.shape.court.optional(),
    format: DuelSummarySchema.shape.format.optional(),
    gear: DuelSummarySchema.shape.gear.optional(),
    kit: Label.optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    player: PlayerUuidSchema.optional(),
    opponent: PlayerUuidSchema.optional(),
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  })
  .refine(
    ({ player, opponent }) =>
      opponent === undefined || (player !== undefined && player !== opponent),
  );
const Totals = z.object({
  matches: NonNegIntSchema,
  wins: NonNegIntSchema,
  draws: NonNegIntSchema,
  stats: Metrics,
});
const PlayerTotals = Totals.extend({
  uuid: PlayerUuidSchema,
  name: BoundedNameSchema,
});
const Breakdown = Totals.extend({ name: Label });
export const DuelBoardSchema = z.object({
  matches: NonNegIntSchema,
  durationMs: NonNegIntSchema,
  draws: NonNegIntSchema,
  players: z.array(PlayerTotals),
  kits: z.array(Breakdown),
  arenas: z.array(Breakdown),
  days: z.array(z.object({ day: z.iso.date(), matches: NonNegIntSchema })),
  weapons: z.array(z.object({ name: Label, damage: z.number() })),
  choices: z.array(
    z.object({ uuid: PlayerUuidSchema, name: BoundedNameSchema }),
  ),
  kitOptions: z.array(Label),
  heat: z.array(
    z.object({
      court: DuelSummarySchema.shape.court,
      cells: z.array(NonNegIntSchema).length(63),
    }),
  ),
  history: z.array(DuelSummarySchema.extend({ id: UuidSchema })),
});
export const DuelMomentsSchema = Moments.nullable();
export const DUEL_PAGE = 12;
export type DuelEvent = z.infer<typeof DuelEventSchema>;
export type DuelQuery = z.infer<typeof DuelQuerySchema>;
export type DuelSummary = z.infer<typeof DuelSummarySchema>;
export type DuelBoard = z.infer<typeof DuelBoardSchema>;
export type DuelMoments = z.infer<typeof Moments>;
export type DuelTotals = z.infer<typeof Totals>;
