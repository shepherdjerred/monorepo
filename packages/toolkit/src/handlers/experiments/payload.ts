import { entityRefToExperimentLink } from "@shepherdjerred/ops-clients/entity-link/index.ts";
import type { CreateExperimentSchema } from "@shepherdjerred/experiments/contract";
import type { z } from "zod";

export const LINK_OPTIONS = {
  link: { type: "string" },
  tracker: { type: "string" },
  flag: { type: "string" },
  "link-url": { type: "string" },
  label: { type: "string" },
} as const;

export type InlineFlagValues = {
  readonly file?: string | undefined;
  readonly owner?: string | undefined;
  readonly start: boolean;
  readonly link?: string | undefined;
  readonly tracker?: string | undefined;
  readonly flag?: string | undefined;
  readonly "link-url"?: string | undefined;
  readonly label?: string | undefined;
  readonly note?: string | undefined;
  readonly outcome?: string | undefined;
  readonly rationale?: string | undefined;
  readonly reason?: string | undefined;
  readonly "review-date"?: string | undefined;
  readonly to?: string | undefined;
  readonly "waive-evidence"?: string | undefined;
};

const ALL_INLINE_KEYS = [
  "link",
  "tracker",
  "flag",
  "link-url",
  "label",
  "note",
  "outcome",
  "rationale",
  "reason",
  "review-date",
  "to",
  "waive-evidence",
] as const;

type InlineFlagKey = (typeof ALL_INLINE_KEYS)[number];

const ALLOWED_INLINE_KEYS: Readonly<
  Record<string, ReadonlySet<InlineFlagKey>>
> = {
  discard: new Set<InlineFlagKey>(["reason"]),
  link: new Set<InlineFlagKey>([
    "link",
    "tracker",
    "flag",
    "link-url",
    "label",
  ]),
  evidence: new Set<InlineFlagKey>([
    "note",
    "link",
    "tracker",
    "flag",
    "link-url",
    "label",
  ]),
  handoff: new Set<InlineFlagKey>(["to", "note"]),
  review: new Set<InlineFlagKey>([
    "outcome",
    "rationale",
    "review-date",
    "waive-evidence",
  ]),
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
      "Inline payload flags are only supported for discard, link, evidence, handoff, and review.",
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
  const hasEntity = values.link !== undefined;
  const hasTracker = values.tracker !== undefined;
  const hasFlag = values.flag !== undefined;
  const hasUrl =
    values["link-url"] !== undefined ||
    (!hasEntity && values.label !== undefined);
  const kindCount =
    Number(hasEntity) + Number(hasTracker) + Number(hasFlag) + Number(hasUrl);
  if (kindCount === 0) {
    if (required) {
      throw new Error(
        "Supply --file <path|-> or one of --link <entity-ref>, --tracker <ISSUE>, --flag <deployment:key>, or --link-url <url> --label <text>.",
      );
    }
    return undefined;
  }
  if (kindCount > 1) {
    throw new Error(
      "Supply only one link kind (--link, --tracker, --flag, or --link-url with --label).",
    );
  }
  if (hasEntity) {
    const resolved = entityRefToExperimentLink(values.link ?? "", values.label);
    if (resolved === null) {
      throw new Error(
        `Invalid --link entity reference ${values.link ?? ""}; expected e.g. AI-123, INC-45, EXP-7, ERR-9, SEC-3, FM-1125, PR-7895, MB-1216, or go/foo.`,
      );
    }
    return resolved;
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

function buildEvidencePayload(
  values: InlineFlagValues,
): Record<string, unknown> {
  if (values.note === undefined) {
    throw new Error("Supply --file <path|-> or --note <text>.");
  }
  const link = parseInlineLink(values, false);
  return link === undefined
    ? { note: values.note }
    : { note: values.note, link };
}

function buildHandoffPayload(
  values: InlineFlagValues,
): Record<string, unknown> {
  if (values.to === undefined) {
    throw new Error("Supply --file <path|-> or --to <actor>.");
  }
  return values.note === undefined
    ? { toOwner: values.to }
    : { toOwner: values.to, note: values.note };
}

function buildReviewPayload(values: InlineFlagValues): Record<string, unknown> {
  if (values.outcome === undefined || values.rationale === undefined) {
    throw new Error(
      "Supply --file <path|-> or both --outcome <keep|revert|inconclusive|extend> and --rationale <text>.",
    );
  }
  return {
    outcome: values.outcome,
    rationale: values.rationale,
    ...(values["review-date"] === undefined
      ? {}
      : { reviewDate: values["review-date"] }),
    ...(values["waive-evidence"] === undefined
      ? {}
      : { waiveEvidenceReason: values["waive-evidence"] }),
  };
}

export function buildInlinePayload(
  subcommand: string,
  values: InlineFlagValues,
): Record<string, unknown> {
  switch (subcommand) {
    case "discard":
      return values.reason === undefined ? {} : { reason: values.reason };
    case "link":
      return { link: parseInlineLink(values, true) };
    case "evidence":
      return buildEvidencePayload(values);
    case "handoff":
      return buildHandoffPayload(values);
    case "review":
      return buildReviewPayload(values);
    default:
      throw new Error(
        `Inline flags are not supported for ${subcommand}. Supply --file <path|->.`,
      );
  }
}
