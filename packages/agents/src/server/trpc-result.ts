import { z } from "zod";

export const TrpcResultSchema = z.object({
  result: z.object({ data: z.unknown() }).optional(),
  error: z
    .object({
      message: z.string().optional(),
      data: z.object({ code: z.string().optional() }).optional(),
    })
    .optional(),
});
