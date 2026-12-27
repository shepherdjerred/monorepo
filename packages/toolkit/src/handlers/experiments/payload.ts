import type { CreateExperimentSchema } from "@shepherdjerred/experiments/contract";
import type { z } from "zod";

export const LINK_OPTIONS = {
  tracker: { type: "string" },
  flag: { type: "string" },
  "link-url": { type: "string" },
  label: { type: "string" },
} as const;

export type InlineFlagValues = {
  readonly file?: string | undefined;
  readonly owner?: string | undefined;
  readonly start: boolean;
  readonly tracker?: string | undefined;
  readonly flag?: string | undefined;
  readonly "link-url"?: string | undefined;
  readonly label?: string | undefined;
  readonly note?: string | undefined;
  readonly outcome?: string | undefined;
  readonly rationale?: string | undefined;
  readonly reason?: string | undefined;
  readonly "review-date"?: string | undefined;
};

const ALL_INLINE_KEYS = [
  "tracker",
  "flag",
  "link-url",
  "label",
  "note",
  "outcome",
  "rationale",
  "reason",
  "review-date",
] as const;

type InlineFlagKey = (typeof ALL_INLINE_KEYS)[number];

const ALLOWED_INLINE_KEYS: Readonly<
  Record<string, ReadonlySet<InlineFlagKey>>
> = {
  discard: new Set<InlineFlagKey>(["reason"]),
  link: new Set<InlineFlagKey>(["tracker", "flag", "link-url", "label"]),
  evidence: new Set<InlineFlagKey>([
    "note",
    "tracker",
    "flag",
    "link-url",
    "label",
  ]),
  review: new Set<InlineFlagKey>(["outcome", "rationale", "review-date"]),
};

const REQUIRED_START_PLAN_FIELDS = [
  ["change", "Proposed change"],
  ["hypothesis", "Hypothesis"],
  ["scope", "Affected scope"],
  ["successCriteria", "Success criteria"],
  ["measurementMethod", "Measurement method"],
] as const;

export function assertStartablePlan(
  body: z.output<typeof CreateExperimentSchema>,
): void {
  const plan = body.plan ?? {};
  const missing: string[] = REQUIRED_START_PLAN_FIELDS.filter(([field]) => {
    const value = plan[field];
    return value === undefined || value.trim() === "";
  }).map(([, label]) => label);
  if (body.reviewDate === undefined || body.reviewDate === null) {
    missing.push("Review date");
  }
  if (missing.length > 0) {
    throw new Error(
      `Cannot --start an incomplete experiment plan. Complete ${missing.join(", ")}.`,
    );
  }
}

export function assertSubcommandFlags(
  subcommand: string,
  values: InlineFlagValues,
): void {
  if (subcommand !== "create" && (values.owner !== undefined || values.start)) {
    throw new Error("--owner and --start are only valid with create.");
  }
  const presentInline = ALL_INLINE_KEYS.filter(
    (key) => values[key] !== undefined,
  );
  if (presentInline.length === 0) return;
  if (values.file !== undefined) {
    throw new Error("Pass either --file or inline flags, not both.");
  }
  const allowed = ALLOWED_INLINE_KEYS[subcommand];
  if (allowed === undefined) {
    throw new Error(
      "Inline payload flags are only supported for discard, link, evidence, and review.",
    );
  }
  const disallowed = presentInline.filter((key) => !allowed.has(key));
  if (disallowed.length > 0) {
    throw new Error(
      `Invalid flags for ${subcommand}: ${disallowed.map((key) => `--${key}`).join(", ")}.`,
    );
  }
}

function parseInlineLink(
  values: InlineFlagValues,
  required: boolean,
): Record<string, unknown> | undefined {
  const hasTracker = values.tracker !== undefined;
  const hasFlag = values.flag !== undefined;
  const hasUrl = values["link-url"] !== undefined || values.label !== undefined;
  const kindCount = Number(hasTracker) + Number(hasFlag) + Number(hasUrl);
  if (kindCount === 0) {
    if (required) {
      throw new Error(
        "Supply --file <path|-> or one of --tracker <ISSUE>, --flag <deployment:key>, or --link-url <url> --label <text>.",
      );
    }
    return undefined;
  }
  if (kindCount > 1) {
    throw new Error(
      "Supply only one link kind (--tracker, --flag, or --link-url with --label).",
    );
  }
  if (hasTracker) return { kind: "tracker", issue: values.tracker };
  if (hasFlag) return parseFlagLink(values.flag ?? "");
  if (values["link-url"] === undefined || values.label === undefined) {
    throw new Error("Pass both --link-url <https://...> and --label <text>.");
  }
  return { kind: "url", label: values.label, url: values["link-url"] };
}

function parseFlagLink(raw: string): Record<string, unknown> {
  const sep = raw.indexOf(":");
  if (sep <= 0 || sep === raw.length - 1)
    throw new Error(
      "Pass --flag as <deployment>:<key>, e.g. scout/prod:dares_enabled.",
    );
  return {
    kind: "flag",
    deployment: raw.slice(0, sep),
    key: raw.slice(sep + 1),
  };
}

export function buildInlinePayload(
  subcommand: string,
  values: InlineFlagValues,
): Record<string, unknown> {
  if (subcommand === "discard") {
    return values.reason === undefined ? {} : { reason: values.reason };
  }
  if (subcommand === "link") {
    return { link: parseInlineLink(values, true) };
  }
  if (subcommand === "evidence") {
    if (values.note === undefined) {
      throw new Error("Supply --file <path|-> or --note <text>.");
    }
    const link = parseInlineLink(values, false);
    return link === undefined
      ? { note: values.note }
      : { note: values.note, link };
  }
  if (subcommand === "review") {
    if (values.outcome === undefined || values.rationale === undefined) {
      throw new Error(
        "Supply --file <path|-> or both --outcome <keep|revert|inconclusive|extend> and --rationale <text>.",
      );
    }
    return values["review-date"] === undefined
      ? { outcome: values.outcome, rationale: values.rationale }
      : {
          outcome: values.outcome,
          rationale: values.rationale,
          reviewDate: values["review-date"],
        };
  }
  throw new Error(
    `Inline flags are not supported for ${subcommand}. Supply --file <path|->.`,
  );
}
