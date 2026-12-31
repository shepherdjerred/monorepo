import { z } from "zod";
import {
  INGEST_CONTRACT,
  IsoTimestampSchema,
  PlayerUuidSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

/**
 * One player's gates in a Stargate network. `newestBuiltAt` is null when the
 * game has no build time for any of them. Owner UUIDs are for counting only and
 * must never be in a public answer.
 */
export const GateOwnerSchema = z.strictObject({
  ownerUuid: PlayerUuidSchema,
  gates: z.number().int().positive(),
  newestBuiltAt: IsoTimestampSchema.nullable(),
});

/**
 * Left out while the capability endpoint does not answer `gateOwners: true`,
 * and when there are too many to list.
 */
export const GateOwnersSchema = z
  .array(GateOwnerSchema)
  .max(INGEST_CONTRACT.maxGateOwners);
