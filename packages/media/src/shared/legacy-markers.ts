import { z } from "zod";

/**
 * Stored JSON and old pods still carry the removed epoch markers. Parsing
 * accepts them, or their absence; new JSON keeps the 0 every old reader expects
 * and every stored hash was built with. Nothing compares the value.
 */
export const LegacyEpochSchema = z.int().min(-1).default(0);
export const legacyRecoveryEpoch = { recoveryEpoch: 0 } as const;
export const legacyOwnershipEpoch = { ownershipEpoch: 0 } as const;
