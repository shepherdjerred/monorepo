import { z } from "zod/v4";

/** Approved copy a target can publish; each Reddit community has its own. */
export const PromotionContentSchema = z.enum([
  "directory",
  "reddit-mcservers",
  "reddit-minecraftserver",
  "reddit-minecraftserverfinder",
  "reddit-minecraftservers",
  "reddit-minecraftsmps",
  "reddit-minecraft-realms",
  "reddit-smp",
]);
