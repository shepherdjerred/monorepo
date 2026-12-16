import { z } from "zod";

export const HubSearchQuerySchema = z.object({
  q: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(25).default(8),
});

const HubSearchItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["deployment", "approval", "service", "commit"]),
  label: z.string().min(1),
  detail: z.string().optional(),
  path: z.string().startsWith("/"),
});
export type HubSearchItem = z.infer<typeof HubSearchItemSchema>;

const HubSearchResponseSchema = z.object({
  items: z.array(HubSearchItemSchema),
});
export type HubSearchResponse = z.infer<typeof HubSearchResponseSchema>;
