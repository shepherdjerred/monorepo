import { z } from "zod";
import type { RecurringCadence } from "@shepherdjerred/finance/engine/recurring.ts";

type BillStatus = "due" | "late" | "paid";

export type Bill = {
  readonly id: string;
  readonly merchant: string;
  readonly account: string;
  readonly category: string;
  readonly cadence: RecurringCadence;
  readonly status: BillStatus;
  /** When it was paid, or when it is expected. */
  readonly date: string; // YYYY-MM-DD
  /** Positive dollars. */
  readonly amount: number;
  /** The bill changes each time, so an unpaid amount is a guess. */
  readonly isEstimate: boolean;
  readonly priceChange: {
    readonly from: number;
    readonly to: number;
    readonly since: string;
  } | null;
  /** The transaction that paid it. */
  readonly transactionId: string | null;
};

export type BillsMonth = {
  readonly today: string;
  readonly month: string;
  /** Soonest first. */
  readonly due: readonly Bill[];
  /** Latest first. */
  readonly paid: readonly Bill[];
  /** Regular bills with nothing due this month, by next date. */
  readonly later: readonly Bill[];
  readonly dueTotal: number;
  readonly paidTotal: number;
  readonly annualTotal: number;
  readonly plans: readonly Plan[];
};

export const BillInput = z.strictObject({
  id: z
    .string()
    .regex(/^(?:bill|fee):.+$/u)
    .max(2500)
    .optional(),
  name: z.string().trim().min(1).max(250),
  amount: z.number().positive().max(1_000_000).multipleOf(0.01),
  cadence: z.enum(["weekly", "biweekly", "monthly", "quarterly", "annual"]),
  nextDueDate: z.iso
    .date()
    .refine((date) => date >= "1900-01-01" && date < "9999-01-01"),
  active: z.boolean(),
});
export type Schedule = z.infer<typeof BillInput>;
export type Plan = Schedule & {
  id: string;
  possible: boolean;
  variable: boolean;
};
