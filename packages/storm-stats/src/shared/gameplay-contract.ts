import { z } from "zod";
import {
  CombatKindSchema,
  IsoTimestampSchema,
  MobLevelSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  PercentSchema,
  PlayerHomeKindSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
  UuidSchema,
  WorldBucketSchema,
} from "./contract.ts";
import { TownSummarySnapshotSchema } from "./ingest-domain-schemas.ts";

export const WeaponStatSchema = z.strictObject({
  weapon: z.string(),
  kills: NonNegIntSchema,
  sharePercent: PercentSchema,
});
export type WeaponStat = z.infer<typeof WeaponStatSchema>;

export const CombatFeedRowSchema = z.strictObject({
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  combatKind: CombatKindSchema,
  killerUuid: PlayerUuidSchema.nullable(),
  killerName: z.string().nullable(),
  killerSkinHash: SkinHashFieldSchema,
  victimUuid: PlayerUuidSchema.nullable(),
  victimName: z.string().nullable(),
  victimSkinHash: SkinHashFieldSchema,
  mobType: z.string().nullable(),
  weapon: z.string(),
  world: WorldBucketSchema,
  mobLevel: MobLevelSchema.nullable(),
});
export type CombatFeedRow = z.infer<typeof CombatFeedRowSchema>;

export const PvpLeaderRowSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  kills: NonNegIntSchema,
  deaths: NonNegIntSchema,
  kdr: NonNegFloatSchema,
  topWeapon: z.string().nullable(),
  mobKills: NonNegIntSchema,
});
export type PvpLeaderRow = z.infer<typeof PvpLeaderRowSchema>;

export const MobCombatRowSchema = z.strictObject({
  mobType: z.string(),
  killedByPlayers: NonNegIntSchema,
  killedPlayers: NonNegIntSchema,
});
export type MobCombatRow = z.infer<typeof MobCombatRowSchema>;

export const HighestMobKillRowSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  highestMobLevel: NonNegIntSchema,
  mobKills: NonNegIntSchema,
});
export type HighestMobKillRow = z.infer<typeof HighestMobKillRowSchema>;

export const BossSlayerRowSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  enderDragon: NonNegIntSchema,
  wither: NonNegIntSchema,
  warden: NonNegIntSchema,
  elderGuardian: NonNegIntSchema,
  totalBosses: NonNegIntSchema,
});
export type BossSlayerRow = z.infer<typeof BossSlayerRowSchema>;

export const SurvivalStreakRowSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  timeSinceDeathTicks: NonNegIntSchema,
  hoursSurvived: NonNegFloatSchema,
});
export type SurvivalStreakRow = z.infer<typeof SurvivalStreakRowSchema>;

export const PvpOverviewResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  kpis: z.strictObject({
    totalPvpKills: NonNegIntSchema,
    totalMobKills: NonNegIntSchema,
    totalPlayerDeaths: NonNegIntSchema,
    uniqueCombatants: NonNegIntSchema,
    deadliestWeapon: z.string().nullable(),
    deadliestMob: z.string().nullable(),
  }),
  topWarriors: z.array(PvpLeaderRowSchema),
  topWeapons: z.array(WeaponStatSchema),
  mobBreakdown: z.array(MobCombatRowSchema),
  recentKills: z.array(CombatFeedRowSchema),
  highestMobKills: z.array(HighestMobKillRowSchema),
  bossSlayers: z.array(BossSlayerRowSchema),
  survivalStreaks: z.array(SurvivalStreakRowSchema),
});
export type PvpOverviewResponse = z.infer<typeof PvpOverviewResponseSchema>;

export const GameplayOverviewResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  economyTop: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      crystals: NonNegIntSchema,
      townName: z.string().nullable(),
      townKind: PlayerHomeKindSchema.nullable(),
    }),
  ),
  towns: z.array(TownSummarySnapshotSchema),
  skillsTop: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      powerLevel: NonNegIntSchema,
      topSkill: z.string().nullable(),
      topSkillLevel: NonNegIntSchema,
    }),
  ),
  rwfTop: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      matches: NonNegIntSchema,
      wins: NonNegIntSchema,
      losses: NonNegIntSchema,
      kills: NonNegIntSchema,
      deaths: NonNegIntSchema,
    }),
  ),
  arenaTop: z.array(
    z.strictObject({
      arena: z.string(),
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      bestWave: NonNegIntSchema,
    }),
  ),
  questsTop: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      questsCompleted: NonNegIntSchema,
      powerLevel: NonNegIntSchema,
    }),
  ),
});
export type GameplayOverviewResponse = z.infer<
  typeof GameplayOverviewResponseSchema
>;
