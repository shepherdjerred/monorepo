import { serverFacts } from "./server-facts.ts";

// Addresses come from `packages/storm-forum/config/forum.json` and surface
// Discord invites come from `packages/the-storm/promotion/discord-invites.json`,
// both validated and injected by `astro.config.ts` at build time.
export const server = {
  ...serverFacts,
  java: {
    ...serverFacts.java,
    address: import.meta.env.THE_STORM_JAVA_ADDRESS,
  },
  bedrock: {
    ...serverFacts.bedrock,
    address: import.meta.env.THE_STORM_BEDROCK_HOST,
    port: import.meta.env.THE_STORM_BEDROCK_PORT,
  },
  discord: {
    landing: import.meta.env.THE_STORM_DISCORD_LANDING,
    about: import.meta.env.THE_STORM_DISCORD_ABOUT,
  },
} as const;
