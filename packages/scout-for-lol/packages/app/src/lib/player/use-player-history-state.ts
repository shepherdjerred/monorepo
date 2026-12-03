import { RiotMatchIdSchema } from "@scout-for-lol/data";
import { z } from "zod";
import type { HistoryCursor } from "#src/components/player/recorded-match-history.tsx";

const Cursors = z.array(
  z.object({
    gameCreationMs: z.number().int(),
    matchId: RiotMatchIdSchema,
    consumed: z.number().int().nonnegative().optional(),
  }),
);

export function readCursors(value: string | null): HistoryCursor[] {
  if (value === null) return [];
  try {
    const parsed = Cursors.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}
