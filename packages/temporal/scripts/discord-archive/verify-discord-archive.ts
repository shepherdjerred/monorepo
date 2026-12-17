import { verifyLatestDiscordArchiveSnapshot } from "#activities/discord-archive/discord-archive-recovery.ts";
import { GuildKeySchema } from "#shared/discord-archive/guild-profiles.ts";

const argument = process.argv
  .slice(2)
  .find((candidate) => candidate.startsWith("--guild="));
if (argument === undefined) {
  console.error("Usage: bun run discord-archive:verify --guild=<key>");
  process.exit(2);
}
const guild = GuildKeySchema.parse(argument.slice("--guild=".length));

console.warn(
  JSON.stringify(await verifyLatestDiscordArchiveSnapshot(guild), null, 2),
);
