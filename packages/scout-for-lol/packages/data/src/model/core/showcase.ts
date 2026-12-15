import { z } from "zod";

export const ShowcaseStateSchema = z.enum(["prematch", "postmatch"]);

const GeneratedShowcaseAssetKindSchema = z.enum([
  "s3-image",
  "discord-screenshot",
  "competition-graph",
  "report-graph",
]);

export const generatedShowcaseAssetFields = {
  kind: GeneratedShowcaseAssetKindSchema,
  status: z.literal("generated"),
  fileName: z.string().min(1),
  src: z.string().min(1),
  byteLength: z.number().int().positive(),
} as const;
