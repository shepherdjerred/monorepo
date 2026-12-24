import { z } from "zod";

export const WorkerVitalsRecordSchema = z.object({
  machineId: z.string().min(1),
  hostname: z.string().nullable(),
  platform: z.string().nullable(),
  cpuUtilPct: z.number().min(0).max(100),
  cpuCores: z.number().int().positive(),
  memoryUsedPct: z.number().min(0).max(100),
  freeMemoryMb: z.number().int().nonnegative(),
  onBattery: z.boolean().nullable(),
  observedAt: z.iso.datetime(),
  lastDispatchedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
});
export type WorkerVitalsRecord = z.infer<typeof WorkerVitalsRecordSchema>;
