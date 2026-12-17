import { GuildInventorySchema } from "#shared/discord-archive/discord-archive-schemas.ts";
import { sha256 } from "#shared/discord-archive/discord-archive-projection.ts";
import {
  resolveGuildProfile,
  type GuildKey,
} from "#shared/discord-archive/guild-profiles.ts";
import {
  InventoryResultSchema,
  type InventoryResult,
} from "#shared/discord-archive/discord-archive-activity-types.ts";
import {
  readCorpusJson,
  validateSeedForApprovedInventory,
} from "./discord-archive-io.ts";
import { createArchiveStore } from "./discord-archive-store.ts";
import {
  putImmutableObject,
  readRequiredObject,
} from "./discord-archive-storage.ts";

/**
 * Operator-approval activities: re-verify an approved inventory by its
 * checksum and validate an approved seed before any backfill runs.
 */

export async function loadApprovedDiscordInventory(input: {
  guild: GuildKey;
  inventoryKey: string;
  expectedSha256: string;
}): Promise<InventoryResult> {
  const profile = resolveGuildProfile(input.guild);
  const store = createArchiveStore(profile);
  const inventory = await readCorpusJson(
    store,
    input.inventoryKey,
    GuildInventorySchema,
  );
  if (
    inventory.guildId !== profile.guildId ||
    inventory.guildSlug !== profile.key
  ) {
    throw new Error(
      `approved inventory ${input.inventoryKey} belongs to ${inventory.guildSlug}/${inventory.guildId}, not profile ${profile.key}`,
    );
  }
  const calculatedChecksum = sha256(
    JSON.stringify({
      schemaVersion: inventory.schemaVersion,
      guildId: inventory.guildId,
      guildSlug: inventory.guildSlug,
      guildName: inventory.guildName,
      discoveredAt: inventory.discoveredAt,
      denylistedChannelIds: inventory.denylistedChannelIds,
      entries: inventory.entries,
    }),
  );
  if (
    inventory.sha256 !== input.expectedSha256 ||
    calculatedChecksum !== input.expectedSha256
  ) {
    throw new Error(
      `inventory approval checksum does not match ${input.inventoryKey}`,
    );
  }
  const bytes = await readRequiredObject({
    store,
    key: input.inventoryKey,
  });
  const inventoryObject = await putImmutableObject({
    store,
    key: input.inventoryKey,
    body: bytes,
    contentType: "application/json",
    writtenAt: inventory.discoveredAt,
  });
  return InventoryResultSchema.parse({
    inventory,
    inventoryKey: input.inventoryKey,
    inventoryObject,
  });
}

export async function validateApprovedDiscordSeed(input: {
  guild: GuildKey;
  seedPrefix: string;
  approvedChannelIds: string[];
}): Promise<void> {
  const profile = resolveGuildProfile(input.guild);
  await validateSeedForApprovedInventory({
    store: createArchiveStore(profile),
    seedPrefix: input.seedPrefix,
    guildId: profile.guildId,
    guildSlug: profile.key,
    approvedChannelIds: input.approvedChannelIds,
  });
}
