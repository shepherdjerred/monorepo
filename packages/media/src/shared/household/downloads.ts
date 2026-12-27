import { z } from "zod";

/** False while new downloads are switched off; requests are still saved. */
export const DownloadsStatusSchema = z.object({ enabled: z.boolean() });
export type DownloadsStatus = z.infer<typeof DownloadsStatusSchema>;
