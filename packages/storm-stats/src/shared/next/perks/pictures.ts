import { z } from "zod";
import picturesJson from "./pictures.json" with { type: "json" };

/** The item drawn beside each thing a track or skill level unlocks. */
export const PERK_PICTURES = z
  .strictObject({
    /** Track unlocks, by their text. */
    unlocks: z.record(z.string(), z.string().min(1)),
    /** Skill perks and abilities, by id. */
    perks: z.record(z.string(), z.string().min(1)),
  })
  .parse(picturesJson);

/** The item for one entry; every entry in the catalogues has one. */
export function perkPicture(
  pictures: Readonly<Record<string, string>>,
  key: string,
): string {
  const item = pictures[key];
  if (item === undefined) throw new Error(`No picture for ${key}`);
  return item;
}
