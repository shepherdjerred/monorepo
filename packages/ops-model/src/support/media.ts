import { z } from "zod";
import { EnvironmentSchema, RequestIdSchema } from "./contract.ts";

export const MediaReceiptLookupSchema = z.strictObject({
  environment: EnvironmentSchema,
  requesterId: z.string().trim().min(1).max(256),
  requestId: RequestIdSchema,
});

export type MediaReceiptLookup = z.output<typeof MediaReceiptLookupSchema>;

export function mediaSourceEventId(requesterId: string, requestId: string) {
  return JSON.stringify([requesterId, requestId]);
}
