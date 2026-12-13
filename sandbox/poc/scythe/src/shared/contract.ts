import { z } from "zod";
import { ScytheCommandSchema } from "#engine/types/commands.ts";

export const FactionIdSchema = z.enum([
  "polania",
  "saxony",
  "crimea",
  "rusviet",
  "nordic",
]);

export const PlayerMatIdSchema = z.enum([
  "industrial",
  "engineering",
  "patriotic",
  "mechanical",
  "agricultural",
]);

export const AiDifficultySchema = z.enum(["easy", "medium"]);

export const GameConfigSchema = z.object({
  playerCount: z.number().int().min(2).max(5),
  banBrokenCombos: z.boolean().default(true),
  enableCoinAuction: z.boolean().default(false),
  allowSimultaneousOverlap: z.boolean().default(true),
  hotseatMode: z.boolean().default(false),
});

export type ContractGameConfig = z.infer<typeof GameConfigSchema>;

export const SeatSetupInputSchema = z.object({
  displayName: z.string().trim().min(1).max(32),
  faction: FactionIdSchema.optional(),
  playerMat: PlayerMatIdSchema.optional(),
  aiDifficulty: AiDifficultySchema.nullable().optional(),
});

export type SeatSetupInput = z.infer<typeof SeatSetupInputSchema>;

export const CreateGameRequestSchema = z.object({
  hostDisplayName: z.string().trim().min(1).max(32),
  seed: z.number().int().optional(),
  config: GameConfigSchema,
  seats: z.array(SeatSetupInputSchema).min(2).max(5),
  startImmediately: z.boolean().default(false),
});

export type CreateGameRequest = z.infer<typeof CreateGameRequestSchema>;

export const JoinGameRequestSchema = z.object({
  inviteCode: z.string().trim().min(4).max(32),
  displayName: z.string().trim().min(1).max(32),
  seatIndex: z.number().int().min(0).max(4).optional(),
});

export type JoinGameRequest = z.infer<typeof JoinGameRequestSchema>;

export const SubmitCommandRequestSchema = z.object({
  gameId: z.string().min(1),
  expectedVersion: z.number().int().min(0),
  command: ScytheCommandSchema,
});

export type SubmitCommandRequest = z.infer<typeof SubmitCommandRequestSchema>;

export const UndoRequestSchema = z.object({
  gameId: z.string().min(1),
  expectedVersion: z.number().int().min(0),
  seatIndex: z.number().int().min(0).max(4),
  mode: z.enum(["step", "turn"]).default("step"),
});

export type UndoRequest = z.infer<typeof UndoRequestSchema>;

export const ReplayStateRequestSchema = z.object({
  gameId: z.string().min(1),
  targetSeq: z.number().int().min(0),
});

export type ReplayStateRequest = z.infer<typeof ReplayStateRequestSchema>;

const RasterImageSchema = z.object({
  url: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export const AssetEntrySchema = RasterImageSchema.extend({
  standard: RasterImageSchema.optional(),
});

export type AssetEntry = z.infer<typeof AssetEntrySchema>;

export const ModelAssetEntrySchema = z.object({
  url: z.string(),
  sizeBytes: z.number().int().nonnegative(),
});

export type ModelAssetEntry = z.infer<typeof ModelAssetEntrySchema>;

export const AudioAssetEntrySchema = z.object({
  url: z.string(),
  kind: z.enum(["music", "sfx"]),
});

export type AudioAssetEntry = z.infer<typeof AudioAssetEntrySchema>;

export const BoardMetaSchema = z.object({
  stitched: z.boolean(),
  upscaled: z.boolean(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  hexFrameUv: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .optional(),
});

export type BoardMeta = z.infer<typeof BoardMetaSchema>;

export const CardTextSchema = z.object({
  encounters: z.record(
    z.string(),
    z.array(z.object({ flavor: z.string(), effect: z.string() })).length(3),
  ),
  objectives: z.record(
    z.string(),
    z.object({ title: z.string(), description: z.string() }),
  ),
});

export const AssetManifestSchema = z.object({
  mode: z.enum(["steam", "procedural"]),
  assets: z.record(z.string(), AssetEntrySchema),
  models: z.record(z.string(), ModelAssetEntrySchema).optional(),
  audio: z.record(z.string(), AudioAssetEntrySchema).optional(),
  boardMeta: BoardMetaSchema.optional(),
  cardText: CardTextSchema.optional(),
});

export type AssetManifest = z.infer<typeof AssetManifestSchema>;

export const SeatSummarySchema = z.object({
  seatIndex: z.number().int().min(0).max(4),
  displayName: z.string(),
  aiDifficulty: AiDifficultySchema.nullable(),
  claimed: z.boolean(),
  faction: FactionIdSchema.nullable(),
  playerMat: PlayerMatIdSchema.nullable(),
});

export type SeatSummary = z.infer<typeof SeatSummarySchema>;

export const GameSummarySchema = z.object({
  id: z.string(),
  inviteCode: z.string(),
  status: z.enum(["LOBBY", "AUCTION", "ACTIVE", "FINISHED"]),
  version: z.number().int(),
  playerCount: z.number().int(),
  hotseatMode: z.boolean(),
  roundNumber: z.number().int(),
  activeSeats: z.array(z.number().int()),
  seats: z.array(SeatSummarySchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type GameSummary = z.infer<typeof GameSummarySchema>;

export const LedgerEventSummarySchema = z.object({
  seq: z.number().int(),
  actor: z.string(),
  turnOwner: z.string(),
  turnFaction: FactionIdSchema,
  turnNumber: z.number().int().positive(),
  endsTurn: z.boolean(),
  recap: z.string().nullable(),
  turnStart: z.number().int(),
  round: z.number().int(),
  summary: z.string(),
  hexIds: z.array(z.string()),
  rolledBack: z.boolean(),
  createdAt: z.string(),
});

export type LedgerEventSummary = z.infer<typeof LedgerEventSummarySchema>;

export const GameSseEventSchema = z.object({
  type: z.literal("state_updated"),
  gameId: z.string(),
  version: z.number().int(),
  seq: z.number().int(),
});

export type GameSseEvent = z.infer<typeof GameSseEventSchema>;

export const SessionInfoSchema = z.object({
  playerId: z.string(),
  displayName: z.string(),
});

export type SessionInfo = z.infer<typeof SessionInfoSchema>;
