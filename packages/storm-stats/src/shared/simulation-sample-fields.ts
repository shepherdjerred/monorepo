import { z } from "zod";

/** Caps recorded on a world and on the server health sample. Key order is the ingest contract. */
export const simulationCapFields = {
  simulationDistance: z.number().int().nonnegative().nullish(),
  monsterCap: z.number().int().nonnegative().nullish(),
  animalCap: z.number().int().nonnegative().nullish(),
};

/** Level and caps recorded on a health sample. Key order is the ingest contract. */
export const simulationSampleFields = {
  simulationLevel: z.number().int().min(0).max(5).nullish(),
  ...simulationCapFields,
};
