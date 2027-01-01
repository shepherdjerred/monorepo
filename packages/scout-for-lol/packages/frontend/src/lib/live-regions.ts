import {
  RegionSchema,
  toReadableRegion,
} from "@scout-for-lol/data/model/riot/league-account.ts";
import { regionShortLabel } from "@scout-for-lol/data/model/riot/auto-alias.ts";

/** Every region Scout polls matches and ranks for. PBE is not a live region. */
export const LIVE_REGIONS = RegionSchema.exclude(["PBE"]).options.map(
  (region) => ({
    code: regionShortLabel(region),
    label: toReadableRegion(region),
  }),
);

export const LIVE_REGION_COUNT = LIVE_REGIONS.length.toString();

export const LIVE_REGION_CODES = new Intl.ListFormat("en-US").format(
  LIVE_REGIONS.map((region) => region.code),
);
