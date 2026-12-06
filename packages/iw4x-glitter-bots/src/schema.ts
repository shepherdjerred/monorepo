import { z } from "zod";

export const SITUATION_CATEGORIES = [
  "kill_generic",
  "kill_headshot",
  "kill_melee",
  "kill_explosive",
  "kill_sniper",
  "kill_shotgun",
  "death_generic",
  "death_melee",
  "death_explosive",
  "death_sniper",
  "suicide_fall",
  "first_blood",
  "revenge",
  "shutdown",
  "multikill",
  "streak_low",
  "streak_high",
  "streak_godlike",
  "tilt",
  "game_start",
  "game_start_winter",
  "killstreak_called",
  "nuke_incoming",
  "game_end_win",
  "game_end_loss",
  "game_end_close",
  "ambient",
  "reply_buddy",
] as const;

export type SituationCategory = (typeof SITUATION_CATEGORIES)[number];

export const SituationCategorySchema = z.enum(SITUATION_CATEGORIES);

export const BotBehaviorSchema = z.object({
  camp: z.number().int().min(0).max(100),
  follow: z.number().int().min(0).max(100),
  sprint: z.number().int().min(0).max(100),
  jump: z.number().int().min(0).max(100),
  strafe: z.number().int().min(0).max(100),
  crouch: z.number().int().min(0).max(100),
  nade: z.number().int().min(0).max(100),
  switchWeapon: z.number().int().min(0).max(100),
  quickscope: z.boolean(),
  skillBase: z.number().int().min(1).max(7),
});

export type BotBehavior = z.infer<typeof BotBehaviorSchema>;

export const SignatureLoadoutSchema = z.object({
  primaries: z.array(z.string().min(1)).min(1),
  secondaries: z.array(z.string().min(1)).min(1),
  offhands: z.array(z.string().min(1)).min(1),
  perks: z.array(z.string().min(1)).default([]),
});

export type SignatureLoadout = z.infer<typeof SignatureLoadoutSchema>;

export const PhraseBankSchema = z.record(
  SituationCategorySchema,
  z.array(z.string().min(1)).min(1),
);

export type PhraseBank = Record<SituationCategory, readonly string[]>;

export const GlitterBotPersonaSchema = z.object({
  /** Matches the style card / person ID in @shepherdjerred/glitter-context. */
  id: z.string().min(1),
  /** Visible in-game bot name (IW4x MAX_NAME_LENGTH is 16 incl. null -> <= 15 chars). */
  botName: z.string().min(1).max(15),
  /** Clan tag (IW4x max 4 visible chars). */
  clanTag: z.string().max(4),
  /** Match aliases for live chat mention routing (case-insensitive). */
  aliases: z.array(z.string().min(1)).min(1),
  /** Short archetype description for docs/logs. */
  archetype: z.string().min(1),
  behavior: BotBehaviorSchema,
  /** Optional signature MW2 loadout pool (skipped in Gun Game). */
  loadout: SignatureLoadoutSchema.optional(),
  phrases: PhraseBankSchema,
});

export type GlitterBotPersona = z.infer<typeof GlitterBotPersonaSchema>;

export const PairBanterSchema = z.object({
  /** Speaker persona id (e.g. "aaron"). */
  speakerId: z.string().min(1),
  /** Target persona id (e.g. "jerred"). */
  targetId: z.string().min(1),
  /** Trigger direction: "kill" (speaker killed target) or "death" (target killed speaker). */
  event: z.enum(["kill", "death"]),
  lines: z.array(z.string().min(1)).min(1),
});

export type PairBanter = z.infer<typeof PairBanterSchema>;
