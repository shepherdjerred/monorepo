import { z } from "zod";

export const SecretFieldSchema = z.enum([
  "username",
  "password",
  "totp",
  "cardholder",
  "number",
  "cvv",
  "expiry_month",
  "expiry_year_2",
  "expiry_year_4",
  "expiry_mmyy",
  "expiry_mmyyyy",
  "zip",
  "first_name",
  "last_name",
  "full_name",
  "email",
  "phone",
  "address_line1",
  "address_line2",
  "city",
  "state",
  "country",
]);
export type SecretField = z.infer<typeof SecretFieldSchema>;

export const FillSecretInputSchema = z.object({
  tabId: z.string().min(1),
  ref: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
  leaseId: z.string().min(1).max(160),
  field: SecretFieldSchema,
  timeoutMs: z.number().int().min(500).max(30_000).default(10_000),
});
export type FillSecretInput = z.infer<typeof FillSecretInputSchema>;

export const FillSecretResultSchema = z.object({
  ok: z.literal(true),
  tabId: z.string().min(1),
  field: SecretFieldSchema,
  url: z.string(),
});
export type FillSecretResult = z.infer<typeof FillSecretResultSchema>;

export const SecretFillElementBaseFields = {
  tagName: z.string(),
  inputType: z.string(),
  autocomplete: z.string(),
  name: z.string(),
  id: z.string(),
  ariaLabel: z.string(),
  placeholder: z.string(),
  inputMode: z.string(),
};

const SecretFillElementMetaSchema = z.object({
  ...SecretFillElementBaseFields,
  formMethod: z.string(),
  formAction: z.string(),
});

export const ResolveVaultFieldRequestSchema = z.object({
  leaseId: z.string().min(1).max(160),
  tabId: z.string().min(1).max(160),
  sessionId: z.string().min(1).max(160),
  currentTopUrl: z.string().min(1).max(2048),
  currentFrameUrl: z.string().min(1).max(2048),
  field: SecretFieldSchema,
  elementMeta: SecretFillElementMetaSchema,
});
export type ResolveVaultFieldRequest = z.infer<
  typeof ResolveVaultFieldRequestSchema
>;

export const TabCleanStatusSchema = z.object({
  tabId: z.string().min(1),
  sessionId: z.string().min(1),
  url: z.string(),
  activeFrameUrl: z.string().nullable(),
  clean: z.boolean(),
  ephemeral: z.boolean(),
  extensionsCount: z.number().int().nonnegative(),
  secretLocked: z.boolean(),
  reason: z.string().optional(),
});
export type TabCleanStatus = z.infer<typeof TabCleanStatusSchema>;
