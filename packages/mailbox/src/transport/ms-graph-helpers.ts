import { z } from "zod";

export const GraphFolderSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  totalItemCount: z.number().int().optional(),
});

export const GraphFolderListSchema = z.object({
  value: z.array(GraphFolderSchema),
});

export const GraphDeltaMessageSchema = z.object({
  id: z.string(),
  receivedDateTime: z.string().optional(),
  "@removed": z.unknown().optional(),
});

export const GraphDeltaResponseSchema = z.object({
  value: z.array(GraphDeltaMessageSchema),
  "@odata.nextLink": z.string().optional(),
  "@odata.deltaLink": z.string().optional(),
});

export const GraphMoveResponseSchema = z.object({
  id: z.string(),
});

export const WELL_KNOWN_GRAPH_FOLDERS = new Set([
  "inbox",
  "junkemail",
  "sentitems",
  "deleteditems",
  "drafts",
  "archive",
]);

export const JUNK_FALLBACK_STATUSES = new Set([400, 404, 405, 501]);

/** Stable positive 31-bit integer UID derived from a Microsoft Graph message ID. */
export function stableGraphUid(providerMessageId: string): number {
  let hash = 2_166_136_261;
  for (let i = 0; i < providerMessageId.length; i += 1) {
    hash ^= providerMessageId.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  const positive = hash & 0x7f_ff_ff_ff;
  return positive === 0 ? 1 : positive;
}

export async function parseJunkResponseId(
  response: Response,
  fallbackId: string,
): Promise<string> {
  if (response.status === 204) return fallbackId;
  const rawText = await response.text();
  if (rawText.trim().length === 0) return fallbackId;
  const parsed = GraphMoveResponseSchema.safeParse(JSON.parse(rawText));
  return parsed.success ? parsed.data.id : fallbackId;
}
