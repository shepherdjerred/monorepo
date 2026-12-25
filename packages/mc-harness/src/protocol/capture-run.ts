import { z } from "zod";
import { BoxSchema, InfoResponseSchema } from "#protocol/bridge.ts";
import {
  PlayerCheckpointSchema,
  CaptureResourceSchema,
} from "#protocol/capture.ts";
import { ClientNameSchema } from "#protocol/client.ts";
import { MapSourceSchema } from "#protocol/ipc.ts";
import { MediaName } from "#protocol/media.ts";

const CleanupSchema = z.union([
  z.strictObject({ kind: z.literal("command"), command: z.string() }),
  z.strictObject({
    kind: z.literal("player-command"),
    command: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[^/\r\n][^\r\n]*$/u),
    expectedMessage: z.string().min(1).max(500),
    standing: z.tuple([z.number(), z.number(), z.number()]),
    look: z.tuple([z.number(), z.number(), z.number()]),
  }),
  z.strictObject({
    kind: z.literal("break"),
    sneak: z.boolean().optional(),
    position: z.tuple([z.number(), z.number(), z.number()]),
    standing: z.tuple([z.number(), z.number(), z.number()]),
  }),
  ...CaptureResourceSchema.options.map((schema) =>
    schema.extend({ kind: z.literal("resource") }),
  ),
]);
/** A capture run's `run.json`. Capture writes it and the daemon reads it back. */
export const RunSchema = z.strictObject({
  schema: z.literal(1),
  mode: z.enum(["observation", "venue", "client-ui"]).optional(),
  interactionSites: z.array(BoxSchema).optional(),
  id: z.string(),
  target: z.string(),
  mapSource: MapSourceSchema.optional(),
  reason: z.string().min(1),
  name: ClientNameSchema,
  inspectors: z.array(z.string()),
  server: InfoResponseSchema.nullable(),
  baseline: z.string().nullable(),
  scene: z.string(),
  sceneHash: z.string(),
  box: BoxSchema,
  anchor: z.tuple([z.number(), z.number(), z.number()]),
  state: z.enum([
    "preflight",
    "checkpoint",
    "setup",
    "capture",
    "cleanup",
    "complete",
    "failed",
    "needs-recovery",
  ]),
  checkpoint: PlayerCheckpointSchema.nullable(),
  snapshot: z.string().nullable(),
  inspection: z.record(z.string(), z.string()).nullable(),
  origin: z
    .strictObject({
      world: z.string(),
      position: z.tuple([z.number(), z.number(), z.number()]),
      yaw: z.number(),
      pitch: z.number(),
    })
    .nullable(),
  staging: z.tuple([z.number(), z.number(), z.number()]).nullable(),
  cleanup: z.array(CleanupSchema),
  captures: z.array(
    z.strictObject({
      name: MediaName,
      source: z.string(),
      sourceHash: z.string(),
      presentation: z.string(),
    }),
  ),
  error: z.string(),
});
export type CaptureRun = z.infer<typeof RunSchema>;
