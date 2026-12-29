/** The plan and grant forms as text, and the requests they become. */
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";

import type {
  CreateGrantRequestSchema,
  UpdatePlanRequestSchema,
} from "#modules/llm/reports/query-schema.ts";
import type { Plan } from "#modules/llm/reports/schema.ts";
import type { Provider } from "#modules/llm/schema.ts";

function amount(message: string, accept: (value: number) => boolean) {
  return z
    .string()
    .trim()
    .refine((text) => text !== "" && accept(Number(text)), message);
}

const dollars = amount(
  "Enter an amount in USD, 0 or more.",
  (value) => Number.isFinite(value) && value >= 0,
);
const tokens = amount(
  "Enter a whole number of tokens, 0 or more.",
  (value) => Number.isSafeInteger(value) && value >= 0,
);
function wholeBetween(low: number, high: number) {
  return (value: number) =>
    Number.isInteger(value) && value >= low && value <= high;
}

export const PlanFormSchema = z
  .object({
    name: z.string().trim().min(1, "Enter the plan's name."),
    fee: dollars,
    credit: dollars,
    rollover: z.boolean(),
    /** Blank means that rolled-over credit never expires. */
    ttlMonths: z.string().trim(),
    cycleDay: amount("Enter a day from 1 to 28.", wholeBetween(1, 28)),
    flagshipTokens: tokens,
    miniTokens: tokens,
  })
  .refine(
    ({ rollover, ttlMonths }) =>
      !rollover || ttlMonths === "" || wholeBetween(1, 120)(Number(ttlMonths)),
    {
      path: ["ttlMonths"],
      message: "Enter 1 to 120 months, or leave it blank.",
    },
  );
type PlanForm = z.infer<typeof PlanFormSchema>;

export function planToForm(plan: Plan): PlanForm {
  return {
    name: plan.plan_name,
    fee: String(plan.monthly_fee_usd),
    credit: String(plan.included_api_credit_usd),
    rollover: plan.credit_rollover,
    ttlMonths:
      plan.credit_ttl_months === null ? "" : String(plan.credit_ttl_months),
    cycleDay: String(plan.billing_cycle_day),
    flagshipTokens: String(plan.complimentary_flagship_daily_tokens),
    miniTokens: String(plan.complimentary_mini_daily_tokens),
  };
}

export function planRequest(
  form: PlanForm,
): z.infer<typeof UpdatePlanRequestSchema> {
  const ttl = form.ttlMonths.trim();
  return {
    plan_name: form.name.trim(),
    monthly_fee_usd: Number(form.fee),
    included_api_credit_usd: Number(form.credit),
    credit_rollover: form.rollover,
    // Without rollover the months mean nothing, so the stored ones stay.
    ...(form.rollover
      ? { credit_ttl_months: ttl === "" ? null : Number(ttl) }
      : {}),
    billing_cycle_day: Number(form.cycleDay),
    complimentary_flagship_daily_tokens: Number(form.flagshipTokens),
    complimentary_mini_daily_tokens: Number(form.miniTokens),
  };
}

export const GrantFormSchema = z
  .object({
    kind: z.enum(["prepaid", "promo"]),
    amount: amount(
      "Enter an amount in USD above 0.",
      (value) => Number.isFinite(value) && value > 0,
    ),
    /** UTC dates as `YYYY-MM-DD`. */
    granted: z.iso.date("Enter the day the credit was added."),
    expires: z.union([z.literal(""), z.iso.date("Enter a valid day.")]),
    note: z.string(),
  })
  .refine(({ granted, expires }) => expires === "" || expires >= granted, {
    path: ["expires"],
    message: "Credit cannot expire before it was added.",
  });
export type GrantForm = z.infer<typeof GrantFormSchema>;

function start(day: string): Temporal.Instant {
  return Temporal.PlainDate.from(day).toZonedDateTime("UTC").toInstant();
}

/** Credit counts from the start of its first UTC day to the end of its last. */
export function grantRequest(
  provider: Provider,
  form: GrantForm,
): z.infer<typeof CreateGrantRequestSchema> {
  return {
    provider,
    grant_type: form.kind,
    amount_usd: Number(form.amount),
    granted_at: start(form.granted).toString(),
    expires_at:
      form.expires === ""
        ? null
        : start(form.expires)
            .add({ hours: 24 })
            .subtract({ seconds: 1 })
            .toString(),
    note: form.note.trim(),
  };
}
