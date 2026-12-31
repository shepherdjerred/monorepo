import { z } from "zod";
import { IsoTimestampSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";

export const COVERAGE_API_PATH = "/api/v1/coverage";

/** When the server began counting each kind of data, by its stream's name. */
export const CoverageResponseSchema = z.strictObject({
  countedSince: z.record(z.string(), IsoTimestampSchema),
});
export type CoverageResponse = z.infer<typeof CoverageResponseSchema>;
