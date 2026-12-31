import { z } from "zod";

/** The paging both "yours" lists take. */
export const PAGE_INPUT = {
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.number().int().min(1).optional(),
};
