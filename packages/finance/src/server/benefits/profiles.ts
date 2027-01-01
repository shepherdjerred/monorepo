import type { BenefitProfile } from "#generated/prisma/client.ts";
import type {
  Decision,
  Setting,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { FinancePrismaTx } from "@shepherdjerred/finance/server/prisma-store-types.ts";

export const KeySchema = z.string().min(1).max(180);
const Amount = z.int().min(1).max(100_000_000);
const Custom = z.strictObject({
  id: KeySchema.startsWith("custom-"),
  name: z.string().trim().min(1).max(100),
  terms: z.string().trim().min(1).max(500),
  cap: Amount.nullable(),
  cadence: z.enum([
    "month",
    "quarter",
    "half",
    "year",
    "anniversary",
    "once",
    "fourYears",
  ]),
});
export const SettingSchema = z.strictObject({
  productId: KeySchema.optional(),
  since: z.iso.date().optional(),
  anniversary: z.iso.date().optional(),
  waived: z.boolean().optional(),
  airline: z.string().trim().min(1).max(80).optional(),
  enrollments: z.record(KeySchema, z.iso.date()).optional(),
  confirmed: z.array(KeySchema).max(200).optional(),
  dismissed: z.array(KeySchema).max(200).optional(),
  custom: z
    .array(Custom)
    .max(100)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      "Use distinct benefit IDs",
    )
    .optional(),
});
export const DecisionSchema = z.strictObject({
  perkId: KeySchema,
  action: z.enum(["confirm", "reject", "link", "use"]),
  transactionId: KeySchema.optional(),
  creditId: KeySchema.optional(),
  date: z.iso.date().optional(),
  amount: Amount.optional(),
});
const Stored = DecisionSchema.extend({ id: KeySchema });
export type Profile = { settings: Setting; decisions: Decision[] };

export function readProfile(row: BenefitProfile | null): Profile {
  if (row === null) return { settings: {}, decisions: [] };
  return {
    settings: SettingSchema.parse(row.settings),
    decisions: z.array(Stored).parse(row.decisions),
  };
}

export async function writeProfile(
  tx: FinancePrismaTx,
  accountId: string,
  {
    before,
    after,
    action,
  }: { before: Profile; after: Profile; action: string },
) {
  await tx.benefitProfile.upsert({
    where: { accountId },
    create: { accountId, ...after },
    update: after,
  });
  await tx.auditEvent.create({
    data: {
      actor: "workbench",
      action,
      entityType: "benefits",
      entityId: accountId,
      before,
      after,
    },
  });
}

/** Already locked by the account merge. Never silently replace a person's configuration. */
export async function mergeProfiles(
  tx: FinancePrismaTx,
  fromId: string,
  intoId: string,
) {
  const source = await tx.benefitProfile.findUnique({
    where: { accountId: fromId },
  });
  if (source === null) return;
  const from = readProfile(source);
  const before = readProfile(
    await tx.benefitProfile.findUnique({ where: { accountId: intoId } }),
  );
  const left = from.settings;
  const right = before.settings;
  const fields = [
    "productId",
    "since",
    "anniversary",
    "waived",
    "airline",
  ] as const;
  const incompatible = fields.some(
    (key) =>
      left[key] !== undefined &&
      right[key] !== undefined &&
      left[key] !== right[key],
  );
  if (
    incompatible ||
    Object.entries(left.enrollments ?? {}).some(
      ([k, v]) =>
        right.enrollments?.[k] !== undefined && right.enrollments[k] !== v,
    )
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Resolve conflicting benefit settings before merging these accounts.",
    });
  }
  const settings = SettingSchema.parse({
    ...left,
    ...right,
    enrollments: { ...left.enrollments, ...right.enrollments },
    confirmed: [
      ...new Set([...(left.confirmed ?? []), ...(right.confirmed ?? [])]),
    ],
    dismissed: [
      ...new Set([...(left.dismissed ?? []), ...(right.dismissed ?? [])]),
    ],
    custom: [...(left.custom ?? []), ...(right.custom ?? [])],
  });
  await writeProfile(tx, intoId, {
    before,
    after: { settings, decisions: [...before.decisions, ...from.decisions] },
    action: "benefits.merge",
  });
  await tx.benefitProfile.delete({ where: { accountId: fromId } });
}
