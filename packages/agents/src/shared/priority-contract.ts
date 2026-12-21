import { z } from "zod";

const label = z.string().trim().min(1).max(500);

export const Priority = z.enum(["p0", "p1", "p2", "p3", "p4", "later"]);
export type PriorityValue = z.infer<typeof Priority>;
export const PriorityOriginSchema = z.enum(["macbook", "other", "user"]);
export type PriorityOrigin = z.infer<typeof PriorityOriginSchema>;
export const CoreId = z.string().regex(/^[\w-]{1,128}$/u);
export const TerminalId = z.string().regex(/^t[a-z0-9]{1,20}$/u);

const priorityMetadata = {
  title: label.optional(),
  machineName: label.optional(),
};

export const PriorityPutSchema = z.strictObject({
  priority: Priority,
  ...priorityMetadata,
  expectedRevision: z.number().int().nonnegative().optional(),
});
export const PriorityDeleteSchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative().optional(),
  ended: z.boolean().optional(),
});
export const PriorityImportSchema = z.strictObject({
  source: z.enum(["macbook", "other"]),
  priorities: z
    .array(
      z.strictObject({
        coreId: CoreId,
        terminalId: TerminalId,
        priority: Priority,
        ...priorityMetadata,
      }),
    )
    .max(1000),
});
export const PriorityStateSchema = z.strictObject({
  coreId: CoreId,
  terminalId: TerminalId,
  priority: Priority.nullable(),
  ended: z.boolean(),
  revision: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime().nullable(),
  ...priorityMetadata,
});

export const PrioritiesOutputSchema = z.strictObject({
  priorities: z.array(PriorityStateSchema),
});
export type PrioritiesOutput = z.infer<typeof PrioritiesOutputSchema>;

export type PriorityState = z.infer<typeof PriorityStateSchema>;
export type PriorityImport = z.infer<typeof PriorityImportSchema>;
export type PriorityPut = z.infer<typeof PriorityPutSchema>;
export type PriorityDelete = z.infer<typeof PriorityDeleteSchema>;
