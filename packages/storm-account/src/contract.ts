import { z } from "zod";

/** Floodgate gives Bedrock players version-0 IDs, which `z.uuid()` rejects. */
export const PlayerId = z.guid();
const Key = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u)
  .max(96);
const Message = z.string().min(1).max(240);
const EpochSeconds = z.int().nonnegative();

export const LoginClaims = z.strictObject({
  version: z.literal(1),
  playerId: PlayerId,
  nonce: z.uuid(),
  issuedAt: EpochSeconds,
  expiresAt: EpochSeconds,
});

export const SettingValue = z.union([
  z.boolean(),
  z.string().min(1).max(96),
  z.int(),
]);
export type SettingValue = z.infer<typeof SettingValue>;

export const SnapshotSetting = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("available"), value: SettingValue }),
  z.strictObject({ status: z.literal("unavailable"), reason: Message }),
]);

export const Snapshot = z.strictObject({
  version: z.literal(1),
  playerName: z.string().min(1).max(64),
  settings: z.record(Key, SnapshotSetting),
});
export type Snapshot = z.infer<typeof Snapshot>;

export const NewChange = z.strictObject({ key: Key, value: SettingValue });
export type NewChange = z.infer<typeof NewChange>;

export const Change = NewChange.extend({
  id: z.uuid(),
  playerId: PlayerId,
});
export type Change = z.infer<typeof Change>;

export const ChangeBatch = z.strictObject({
  version: z.literal(1),
  changes: z.array(Change).max(50),
});

export const Acknowledgement = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("applied"), value: SettingValue }),
  z.strictObject({ status: z.literal("rejected"), reason: Message }),
]);
export type Acknowledgement = z.infer<typeof Acknowledgement>;
