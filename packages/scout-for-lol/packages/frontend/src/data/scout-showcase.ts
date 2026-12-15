import { z } from "zod";
import {
  generatedShowcaseAssetFields,
  ShowcaseStateSchema,
} from "@scout-for-lol/data/model/core/showcase.ts";
import rawShowcaseAssets from "./generated/scout-showcase-assets.json";

const BaseScoutShowcaseAssetSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  group: z.string().min(1),
  description: z.string().min(1).optional(),
  state: ShowcaseStateSchema.optional(),
  queue: z.string().min(1).optional(),
  playerCount: z.number().int().positive().optional(),
  sourceKeys: z.array(z.string().min(1)),
});

export const GeneratedScoutShowcaseAssetSchema =
  BaseScoutShowcaseAssetSchema.extend(generatedShowcaseAssetFields);

const UnsupportedScoutShowcaseAssetSchema = BaseScoutShowcaseAssetSchema.extend(
  {
    kind: z.literal("unsupported"),
    status: z.literal("unsupported"),
    reason: z.string().min(1),
  },
);

const ScoutShowcaseAssetSchema = z.discriminatedUnion("status", [
  GeneratedScoutShowcaseAssetSchema,
  UnsupportedScoutShowcaseAssetSchema,
]);

const ScoutShowcaseAssetIndexSchema = z.strictObject({
  version: z.literal(1),
  generatedAt: z.iso.datetime(),
  assets: z.array(ScoutShowcaseAssetSchema),
});

const scoutShowcaseAssetIndex =
  ScoutShowcaseAssetIndexSchema.parse(rawShowcaseAssets);

export const generatedScoutShowcaseAssets =
  scoutShowcaseAssetIndex.assets.flatMap((asset) =>
    asset.status === "generated" ? [asset] : [],
  );

export function getGeneratedScoutShowcaseAssetSrc(id: string): string {
  const asset = generatedScoutShowcaseAssets.find(
    (candidate) => candidate.id === id,
  );
  if (asset === undefined) {
    throw new Error(`Missing generated Scout showcase asset: ${id}`);
  }
  return asset.src;
}
