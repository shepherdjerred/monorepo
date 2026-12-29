import { z } from "zod";

export const ReportSchema = z.strictObject({
  requestId: z.uuid(),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(8000),
  kind: z.enum(["question", "bug", "idea"]),
  playback: z
    .strictObject({
      session: z.uuid(),
      position: z.number().int().min(0).max(604_800).optional(),
    })
    .optional(),
});

export const ReportReceiptSchema = z.strictObject({
  id: z.string().regex(/^SUP-[1-9]\d*$/u),
});

export const ReportHistorySchema = z.array(
  z.strictObject({
    id: ReportReceiptSchema.shape.id,
    title: z.string(),
    state: z.enum([
      "needs-reply",
      "investigating",
      "waiting-on-customer",
      "resolved",
    ]),
    createdAt: z.iso.datetime(),
    messages: z.array(
      z.strictObject({
        id: z.uuid(),
        kind: z.enum(["inbound", "reply"]),
        body: z.string(),
        createdAt: z.iso.datetime(),
      }),
    ),
  }),
);

export type Report = z.output<typeof ReportSchema>;
export type ReportHistory = z.output<typeof ReportHistorySchema>;
