import { z } from "zod";

/** How the files of an external server are read (external/files.ts). */
export const ServerFilesSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("shared"),
    logFile: z.string().min(1),
    stormDataDir: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("http"),
    /** Origin of the files service, for example `http://10.42.0.7:18082`. */
    url: z.url({ protocol: /^https?$/u }),
    token: z.string().min(16),
  }),
]);
export type ServerFiles = z.infer<typeof ServerFilesSchema>;

/** What an external server adds to the connection in `ServerInfo`. */
const ExternalServerShape = {
  kind: z.literal("external"),
  files: ServerFilesSchema,
  /** Paper's UDP Query port; declared only where a suite reads Query. */
  queryPort: z.number().int().positive().nullable(),
};

const ConnectionShape = {
  host: z.string().min(1),
  gamePort: z.number().int().positive(),
  rconPort: z.number().int().positive(),
  rconPassword: z.string().min(16),
};

// A run started by us in Docker, or an already-running server (external/inputs.ts).
export const ServerInfoSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("container"),
    containerId: z.string().min(12),
    bootMs: z.number(),
    ...ConnectionShape,
  }),
  z.object({ ...ExternalServerShape, ...ConnectionShape }),
]);
export type ServerInfo = z.infer<typeof ServerInfoSchema>;
