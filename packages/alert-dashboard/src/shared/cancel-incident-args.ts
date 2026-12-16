import { z } from "zod";

import { InstantTextSchema } from "#shared/time";

/**
 * The incident this script was written for. Kept as the default so the
 * reviewed command in README.md keeps selecting exactly what it documents:
 * widening the blast radius of an existing runbook by omission is how an
 * operator cancels notifications they never meant to touch.
 */
const DEFAULT_ALERTNAME = "TemporalWorkflowFailed";

export const CancelIncidentArgsSchema = z
  .object({
    database: z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u, "must be a postgres:// URL"),
    // Left optional so the contradiction below can be judged on what the
    // operator actually typed. Defaulting here first would make an explicit
    // `--alertname TemporalWorkflowFailed` indistinguishable from omitting it,
    // and the pair would be accepted rather than refused.
    alertname: z.string().min(1).optional(),
    // Every pending row in the window, including rows carrying no occurrences
    // at all — which no alertname can select, and which nothing else can ever
    // clear. Opt in explicitly; it cancels unrelated alerts too.
    allAlertnames: z.boolean(),
    from: InstantTextSchema,
    to: InstantTextSchema,
    operator: z.string().min(1),
    reason: z.string().min(10),
    confirm: z.boolean(),
  })
  .superRefine((value, context) => {
    if (value.allAlertnames && value.alertname !== undefined) {
      context.addIssue({
        code: "custom",
        message: "--all-alertnames cannot be combined with --alertname",
      });
    }
  })
  .transform((value) => ({
    ...value,
    alertname: value.alertname ?? DEFAULT_ALERTNAME,
  }));
