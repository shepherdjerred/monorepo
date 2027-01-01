import type { Client } from "@temporalio/client";
import { z } from "zod/v4";
import {
  ChannelStateResultSchema,
  InventoryResultSchema,
} from "#shared/discord-archive/discord-archive-activity-types.ts";
import { GuildSnapshotSchema } from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  GUILD_KEYS,
  GuildKeySchema,
} from "#shared/discord-archive/guild-profiles.ts";
import { withTemporalClient } from "#scripts/temporal-client.ts";
import {
  parseOperatorFlags,
  startOperatorWorkflow,
} from "#scripts/glitter/operator-workflow-client.ts";

function usage(): never {
  console.error(
    [
      `Every command requires --guild=<${GUILD_KEYS.join("|")}>.`,
      "Usage:",
      "  TEMPORAL_NAMESPACE=prod bun run discord-archive:operate inventory --guild=<key>",
      "  TEMPORAL_NAMESPACE=prod bun run discord-archive:operate canary --guild=<key> --channel-id=<id> [--seed-prefix=<prefix>] [--max-pages=<n>]",
      "  TEMPORAL_NAMESPACE=prod bun run discord-archive:operate backfill --guild=<key> --inventory-key=<key> --inventory-sha=<sha256> [--seed-prefix=<prefix>] [--max-pages=<n>] [--wait=true]",
      "  TEMPORAL_NAMESPACE=prod bun run discord-archive:operate daily --guild=<key> [--wait=true]",
      "  TEMPORAL_NAMESPACE=prod bun run discord-archive:operate publish-stats --guild=<key> --snapshot-id=<id> [--wait=true]",
    ].join("\n"),
  );
  process.exit(2);
}

function flags(argv: readonly string[]): Record<string, string> {
  return parseOperatorFlags(argv, usage);
}

const GuildFlagSchema = { guild: GuildKeySchema } as const;

async function printSnapshotResult(
  handle: Awaited<ReturnType<typeof startOperatorWorkflow>>,
): Promise<void> {
  const result = z
    .looseObject({ snapshot: GuildSnapshotSchema })
    .parse(await handle.result());
  console.warn(JSON.stringify(result, null, 2));
}

async function runInventory(
  client: Client,
  argv: readonly string[],
): Promise<void> {
  const parsed = z.object(GuildFlagSchema).strict().parse(flags(argv));
  const handle = await startOperatorWorkflow({
    client,
    workflowType: "runDiscordArchiveInventory",
    workflowId: `discord-archive-inventory-${parsed.guild}-${crypto.randomUUID()}`,
    args: [{ guild: parsed.guild }],
  });
  const result = InventoryResultSchema.parse(await handle.result());
  console.warn(
    JSON.stringify(
      {
        guild: parsed.guild,
        inventoryKey: result.inventoryKey,
        inventorySha256: result.inventory.sha256,
        guildId: result.inventory.guildId,
        guildName: result.inventory.guildName,
        included: result.inventory.entries.filter(
          (entry) => entry.scopeDecision === "include",
        ),
        excluded: result.inventory.entries.filter(
          (entry) => entry.scopeDecision !== "include",
        ),
      },
      null,
      2,
    ),
  );
}

async function runCanary(
  client: Client,
  argv: readonly string[],
): Promise<void> {
  const parsed = z
    .object({
      ...GuildFlagSchema,
      "channel-id": z.string().regex(/^\d+$/),
      "seed-prefix": z.string().min(1).optional(),
      "max-pages": z.coerce.number().int().positive().default(100),
    })
    .strict()
    .parse(flags(argv));
  const snapshotId = crypto.randomUUID();
  const handle = await startOperatorWorkflow({
    client,
    workflowType: "runDiscordArchiveChannelBackfill",
    workflowId: `discord-archive-canary-${parsed.guild}-${parsed["channel-id"]}-${snapshotId}`,
    args: [
      {
        guild: parsed.guild,
        snapshotId,
        channelId: parsed["channel-id"],
        verifiedAt: new Date().toISOString(),
        ...(parsed["seed-prefix"] === undefined
          ? {}
          : { seedPrefix: parsed["seed-prefix"] }),
        maxPages: parsed["max-pages"],
      },
    ],
  });
  console.warn(
    JSON.stringify(
      ChannelStateResultSchema.parse(await handle.result()),
      null,
      2,
    ),
  );
}

async function runBackfill(
  client: Client,
  argv: readonly string[],
): Promise<void> {
  const parsed = z
    .object({
      ...GuildFlagSchema,
      "inventory-key": z.string().min(1),
      "inventory-sha": z.string().regex(/^[0-9a-f]{64}$/),
      "seed-prefix": z.string().min(1).optional(),
      "max-pages": z.coerce.number().int().positive().optional(),
      wait: z.enum(["true", "false"]).default("false"),
    })
    .strict()
    .parse(flags(argv));
  const handle = await startOperatorWorkflow({
    client,
    workflowType: "runDiscordArchiveBackfill",
    workflowId: `discord-archive-backfill-${parsed.guild}-${crypto.randomUUID()}`,
    args: [
      {
        guild: parsed.guild,
        inventoryKey: parsed["inventory-key"],
        inventorySha256: parsed["inventory-sha"],
        ...(parsed["seed-prefix"] === undefined
          ? {}
          : { seedPrefix: parsed["seed-prefix"] }),
        ...(parsed["max-pages"] === undefined
          ? {}
          : { maxPagesPerChannel: parsed["max-pages"] }),
      },
    ],
  });
  if (parsed.wait === "true") {
    await printSnapshotResult(handle);
  }
}

async function runDaily(
  client: Client,
  argv: readonly string[],
): Promise<void> {
  const parsed = z
    .object({
      ...GuildFlagSchema,
      wait: z.enum(["true", "false"]).default("false"),
    })
    .strict()
    .parse(flags(argv));
  const handle = await startOperatorWorkflow({
    client,
    workflowType: "runDiscordArchiveDaily",
    workflowId: `discord-archive-daily-${parsed.guild}-manual-${crypto.randomUUID()}`,
    args: [{ guild: parsed.guild }],
  });
  if (parsed.wait === "true") {
    await printSnapshotResult(handle);
  }
}

/** Republishes a finalized snapshot's stats, e.g. after a guild's first backfill. */
async function runPublishStats(
  client: Client,
  argv: readonly string[],
): Promise<void> {
  const parsed = z
    .object({
      ...GuildFlagSchema,
      "snapshot-id": z.uuid(),
      wait: z.enum(["true", "false"]).default("false"),
    })
    .strict()
    .parse(flags(argv));
  const handle = await startOperatorWorkflow({
    client,
    workflowType: "runDiscordArchivePublishStats",
    workflowId: `discord-archive-publish-stats-${parsed.guild}-${parsed["snapshot-id"]}-${crypto.randomUUID()}`,
    args: [{ guild: parsed.guild, snapshotId: parsed["snapshot-id"] }],
  });
  if (parsed.wait === "true") {
    console.warn(JSON.stringify(await handle.result(), null, 2));
  }
}

async function main(): Promise<void> {
  const [command, ...argv] = process.argv.slice(2);
  if (command === undefined) {
    usage();
  }
  await withTemporalClient({}, async (client) => {
    switch (command) {
      case "inventory": {
        await runInventory(client, argv);

        break;
      }
      case "canary": {
        await runCanary(client, argv);

        break;
      }
      case "backfill": {
        await runBackfill(client, argv);

        break;
      }
      case "daily": {
        await runDaily(client, argv);

        break;
      }
      case "publish-stats": {
        await runPublishStats(client, argv);

        break;
      }
      default: {
        usage();
      }
    }
  });
}

await main();
