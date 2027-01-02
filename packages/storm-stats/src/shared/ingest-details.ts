import { z } from "zod";
import {
  BoundedNameSchema,
  DayStringSchema,
  INGEST_CONTRACT,
  IsoTimestampSchema,
  NonNegIntSchema,
  PlayerUuidSchema,
  UuidSchema,
} from "./contract.ts";
import {
  SeasonalActivitySnapshotSchema,
  SeasonalActiveEventSnapshotSchema,
} from "./ingest/seasonal-schemas.ts";

/**
 * Detail events: town rosters and land, skill choices, track promotions, mining
 * by type, shop prices, seasonal events, town visits, a privacy setting and
 * Search and Destroy kills. The game sends them only after the capability
 * endpoint answers `details: true`, and only when they change.
 *
 * `town_details`, `shop_listings`, `seasonal_calendar` and `shared_play_optins`
 * each hold a complete set that replaces the last one. The rest hold only new or changed rows.
 */
const IdentifierSchema = z.string().regex(/^[a-z0-9][a-z0-9_:.-]{0,79}$/u);
const PriceSchema = z.number().int().positive();

function envelope<const T extends string>(type: T) {
  return {
    type: z.literal(type),
    eventId: UuidSchema,
    occurredAt: IsoTimestampSchema,
  };
}

/** The player used `/reset`: every detail row about them must go. */
export const PlayerResetEventSchema = z.strictObject({
  ...envelope("player_reset"),
  playerUuid: PlayerUuidSchema,
});

export const TownMemberSchema = z.strictObject({
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  role: z.enum(["owner", "assistant", "member"]),
});

export const TownChunkSchema = z.strictObject({
  x: z.number().int(),
  z: z.number().int(),
});

export const TownLandSchema = z.strictObject({
  world: z.string().min(1).max(64),
  chunks: z.array(TownChunkSchema).min(1),
});

/**
 * Towns in historical custody are never sent, so `heritage` is refused.
 * `claimLimit` is the most chunks the game lets it hold now. It is sent only
 * once the capability endpoint answers `townClaimLimits: true`.
 */
export const TownDetailSchema = z.strictObject({
  townId: UuidSchema,
  name: z.string().min(1).max(80),
  kind: z.enum(["town", "camp"]),
  claimLimit: z.number().int().nonnegative().optional(),
  members: z.array(TownMemberSchema),
  land: z.array(TownLandSchema),
});

export const NationSchema = z.strictObject({
  nationId: UuidSchema,
  name: z.string().min(1).max(80),
  leadTownId: UuidSchema,
  townIds: z.array(UuidSchema).min(1),
});

/** `joinsSince` is when the game began recording joins; null means it doesn't. */
export const TownDetailsEventSchema = z.strictObject({
  ...envelope("town_details"),
  towns: z.array(TownDetailSchema).max(INGEST_CONTRACT.maxDetailTowns),
  nations: z.array(NationSchema).max(INGEST_CONTRACT.maxDetailTowns),
  joinsSince: IsoTimestampSchema.nullable(),
});

/**
 * Chunks claimed and members who joined on one Pacific day. The game can only
 * see chunks still claimed and members who stayed, so a later count may be
 * lower. The highest count received is kept. null `joins` means not recorded.
 */
export const TownDaySchema = z.strictObject({
  townId: UuidSchema,
  day: DayStringSchema,
  claims: NonNegIntSchema,
  joins: NonNegIntSchema.nullable(),
});

export const TownDaysEventSchema = z.strictObject({
  ...envelope("town_days"),
  days: z.array(TownDaySchema).min(1).max(INGEST_CONTRACT.maxTownDays),
});

const pacificDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Whether `weekStart` is a Monday whose Pacific week was over at `at`. */
function isFinishedWeek(weekStart: string, at: string): boolean {
  const next = new Date(`${weekStart}T00:00:00Z`);
  if (next.getUTCDay() !== 1) {
    return false;
  }
  next.setUTCDate(next.getUTCDate() + 7);
  return pacificDay.format(new Date(at)) >= next.toISOString().slice(0, 10);
}

export const TownVisitSchema = z.strictObject({
  townId: UuidSchema,
  visitors: z.number().int().min(INGEST_CONTRACT.minTownVisitors),
});

/**
 * How many different non-members visited in one finished Pacific week, never who
 * or when. A running week is refused so nobody can watch the count rise. Camps
 * are never sent, and neither is a town with fewer than `minTownVisitors`: a
 * small number could give away who came. `trackedSince` is when counting began.
 */
export const TownVisitsEventSchema = z
  .strictObject({
    ...envelope("town_visits"),
    weekStart: DayStringSchema,
    trackedSince: IsoTimestampSchema,
    towns: z.array(TownVisitSchema).max(INGEST_CONTRACT.maxDetailTowns),
  })
  .refine((event) => isFinishedWeek(event.weekStart, event.occurredAt), {
    path: ["weekStart"],
    message: "Expected the Monday of a week that is over",
  });

/**
 * Everyone who turned on "Rivals and plays most with". It is off by default, so
 * a player who isn't listed has it off.
 */
export const SharedPlayOptInsEventSchema = z.strictObject({
  ...envelope("shared_play_optins"),
  playerUuids: z
    .array(PlayerUuidSchema)
    .max(INGEST_CONTRACT.maxSharedPlayOptIns),
});

export const SkillSpecializationSchema = z.strictObject({
  skill: IdentifierSchema,
  tier1: IdentifierSchema.nullable(),
  tier2: IdentifierSchema.nullable(),
});

/** One player's current choices. An empty list means they have none. */
export const PlayerSpecializationsSchema = z.strictObject({
  playerUuid: PlayerUuidSchema,
  skills: z.array(SkillSpecializationSchema).max(64),
});

export const PlayerSpecializationsEventSchema = z.strictObject({
  ...envelope("player_specializations"),
  players: z
    .array(PlayerSpecializationsSchema)
    .min(1)
    .max(INGEST_CONTRACT.maxDetailPlayers),
});

/** One `track:<track>:<level>` ledger row. Past tracks keep their old id. */
export const TrackPromotionSchema = z.strictObject({
  ledgerId: z.number().int().positive(),
  playerUuid: PlayerUuidSchema,
  track: IdentifierSchema,
  level: z.number().int().min(1).max(5),
  price: PriceSchema,
  at: IsoTimestampSchema,
});

export const TrackPromotionsEventSchema = z.strictObject({
  ...envelope("track_promotions"),
  promotions: z
    .array(TrackPromotionSchema)
    .min(1)
    .max(INGEST_CONTRACT.maxTrackPromotions),
});

/** Lifetime blocks mined by type, as of `capturedAt`. Zero counts are omitted. */
export const PlayerMiningSchema = z.strictObject({
  playerUuid: PlayerUuidSchema,
  capturedAt: IsoTimestampSchema,
  mined: z
    .record(IdentifierSchema, z.number().int().positive())
    .refine(
      (mined) => Object.keys(mined).length <= INGEST_CONTRACT.maxMinedTypes,
      { message: "Too many block types" },
    ),
});

export const PlayerMiningEventSchema = z.strictObject({
  ...envelope("player_mining"),
  players: z
    .array(PlayerMiningSchema)
    .min(1)
    .max(INGEST_CONTRACT.maxDetailPlayers),
});

/**
 * One chest shop. Its location is never sent. Prices are for `quantity` items;
 * `special` marks an enchanted, named or otherwise changed item. `stock` is
 * null when it is not known.
 */
export const ShopListingSchema = z.strictObject({
  shopId: z.number().int().positive(),
  ownerKind: z.enum(["player", "town", "admin"]),
  ownerUuid: PlayerUuidSchema.nullable(),
  ownerName: z.string().min(1).max(80),
  material: IdentifierSchema,
  special: z.boolean(),
  quantity: z.number().int().positive(),
  buyPrice: PriceSchema.nullable(),
  sellPrice: PriceSchema.nullable(),
  stock: NonNegIntSchema.nullable(),
});

export const ShopListingsEventSchema = z.strictObject({
  ...envelope("shop_listings"),
  listings: z.array(ShopListingSchema).max(INGEST_CONTRACT.maxShopListings),
});

/** A seasonal event with the dates of one occurrence. */
export const SeasonalEventSchema = SeasonalActiveEventSnapshotSchema.omit({
  inGracePeriod: true,
  activities: true,
});

export const SeasonalCalendarEventSchema = z.strictObject({
  event: SeasonalEventSchema,
  activities: z
    .array(
      SeasonalActivitySnapshotSchema.pick({ id: true, name: true, kind: true }),
    )
    .max(32),
});

/** Every yearly event with its current or next dates. */
export const SeasonalCalendarEventsSchema = z.strictObject({
  ...envelope("seasonal_calendar"),
  events: z
    .array(SeasonalCalendarEventSchema)
    .max(INGEST_CONTRACT.maxSeasonalEvents),
});

/**
 * `milestones` are the totals (goal) or finds (hunt) that paid out. Places up to
 * `prizedPlaces` won a contest prize; 0 for other activities.
 */
export const SeasonalActivityResultSchema =
  SeasonalActivitySnapshotSchema.extend({
    milestones: z.array(z.number().int().positive()).max(32),
    prizedPlaces: NonNegIntSchema,
  });

/** Results of one occurrence. `year` is the year it starts in. */
export const SeasonalResultEventSchema = z.strictObject({
  ...envelope("seasonal_result"),
  event: SeasonalEventSchema,
  year: z.number().int().min(2020).max(9999),
  complete: z.boolean(),
  participants: NonNegIntSchema,
  activities: z.array(SeasonalActivityResultSchema).max(32),
});

/** `playerUuid` is null for a bot: the match log doesn't say which one it was. */
export const RwfFighterSchema = z.strictObject({
  playerUuid: PlayerUuidSchema.nullable(),
});

/**
 * One death in a Search and Destroy match, never with where it happened.
 * `killer` is null when nobody was credited. `sequence` orders the deaths of one
 * match and has gaps.
 */
export const RwfKillSchema = z.strictObject({
  matchId: UuidSchema,
  sequence: NonNegIntSchema,
  at: IsoTimestampSchema,
  killer: RwfFighterSchema.nullable(),
  victim: RwfFighterSchema,
  killerKit: z.string().min(1).max(64).nullable(),
  cause: z.string().min(1).max(64),
});

export const RwfKillsEventSchema = z.strictObject({
  ...envelope("rwf_kills"),
  kills: z.array(RwfKillSchema).min(1).max(INGEST_CONTRACT.maxRwfKills),
});

export const RecipeIngredientSchema = z.strictObject({
  anyOf: z.array(IdentifierSchema).min(1).max(2000),
  needs: z.number().int().positive(),
});

/** One way to make `makes` of an item. Each ingredient takes `needs` of any one of `anyOf`. */
export const ItemRecipeSchema = z.strictObject({
  item: IdentifierSchema,
  makes: z.number().int().positive(),
  smelted: z.boolean(),
  ingredients: z.array(RecipeIngredientSchema).min(1).max(9),
});

/** Every recipe the server has for plain items: no names, enchantments or other data. */
export const ItemRecipesEventSchema = z.strictObject({
  ...envelope("item_recipes"),
  recipes: z.array(ItemRecipeSchema).min(1).max(INGEST_CONTRACT.maxItemRecipes),
});

export const DETAIL_EVENT_SCHEMAS = [
  PlayerResetEventSchema,
  TownDetailsEventSchema,
  TownDaysEventSchema,
  PlayerSpecializationsEventSchema,
  TrackPromotionsEventSchema,
  PlayerMiningEventSchema,
  ShopListingsEventSchema,
  SeasonalCalendarEventsSchema,
  SeasonalResultEventSchema,
  TownVisitsEventSchema,
  SharedPlayOptInsEventSchema,
  RwfKillsEventSchema,
  ItemRecipesEventSchema,
] as const;

const DetailEventSchema = z.discriminatedUnion("type", DETAIL_EVENT_SCHEMAS);
export type DetailEvent = z.infer<typeof DetailEventSchema>;
