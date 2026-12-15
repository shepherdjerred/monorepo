import {
  RENOVATE_MIN_RELEASE_AGE_MS,
  type RankedRenovateUpdate,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";

export const AgeConfigSchema = z
  .object({
    minimumReleaseAge: z.string().nullish(),
    minimumReleaseAgeBuffer: z.string().nullish(),
    minimumReleaseAgeBehaviour: z.string().optional(),
    minimumReleaseAgePackageManagerSync: z.boolean().optional(),
    internalChecksFilter: z.string().optional(),
    packageRules: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .loose();

export type AgeConfig = z.infer<typeof AgeConfigSchema>;
type Bake = RankedRenovateUpdate["bake"];

type Release = {
  readonly updateType?: string | undefined;
  readonly releaseTimestamp?: string | null | undefined;
  readonly pendingChecks?: boolean | undefined;
};

const AGE_SETTING_KEYS = [
  "minimumReleaseAge",
  "minimumReleaseAgeBuffer",
  "minimumReleaseAgeBehaviour",
  "minimumReleaseAgePackageManagerSync",
  "internalChecksFilter",
] as const;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function durationMs(value: string | null): number | undefined {
  if (value === null) return 0;
  const match = /^(\d+)\s*(minute|hour|day|week)s?$/u.exec(value);
  if (match === null) return undefined;
  const amount = Number(match[1]);
  const units: Record<string, number> = {
    minute: MINUTE_MS,
    hour: HOUR_MS,
    day: DAY_MS,
    week: 7 * DAY_MS,
  };
  const result = amount * (units[match[2] ?? ""] ?? Number.NaN);
  return Number.isSafeInteger(result) ? result : undefined;
}

function overridesAge(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    AGE_SETTING_KEYS.some((key) => key in value)
  );
}

// A scan may still use a checkout from before the uniform policy. Never
// interpret a scoped override or a weaker policy as permission to publish.
function effectiveAge(config: AgeConfig): number | undefined {
  if (
    config.minimumReleaseAgeBehaviour !== "timestamp-required" ||
    config.minimumReleaseAgePackageManagerSync === true ||
    Object.values(config).some((value) => overridesAge(value)) ||
    config.packageRules?.some((rule) => overridesAge(rule)) === true
  )
    return undefined;

  const age = durationMs(config.minimumReleaseAge ?? null);
  // Renovate adds this default buffer when minimumReleaseAge is set.
  const buffer = durationMs(
    config.minimumReleaseAgeBuffer === undefined
      ? "30 minutes"
      : config.minimumReleaseAgeBuffer,
  );
  if (
    age === undefined ||
    buffer === undefined ||
    age < RENOVATE_MIN_RELEASE_AGE_MS
  )
    return undefined;
  return age + buffer;
}

const ReleaseTimestamp = z.iso.datetime({ offset: true });

export function bakeForUpdate(input: {
  config: AgeConfig;
  lookupName: string;
  datasource: string | null;
  update: Release;
  now: Date;
}): Bake {
  const { config, update, now } = input;
  const age = effectiveAge(config);
  if (age === undefined) {
    return {
      state: "unknown",
      eligibleAt: null,
      reason: "Release-age policy needs verification.",
    };
  }
  if (config.internalChecksFilter !== "strict") {
    return {
      state: "unknown",
      eligibleAt: null,
      reason: "Renovate lookup did not use strict release-age checks.",
    };
  }
  const parsed = ReleaseTimestamp.safeParse(update.releaseTimestamp);
  const timestamp = parsed.success ? Date.parse(parsed.data) : Number.NaN;
  const readyAt = timestamp + age;
  if (
    !Number.isFinite(now.getTime()) ||
    !Number.isFinite(new Date(readyAt).getTime())
  ) {
    return {
      state: "unknown",
      eligibleAt: null,
      reason:
        "The exact release timestamp or eligibility date is missing or invalid.",
    };
  }
  const dates = {
    latestReleaseAt: new Date(timestamp).toISOString(),
    eligibleAt: new Date(readyAt).toISOString(),
  };
  if (readyAt > now.getTime()) {
    return {
      state: "waiting",
      ...dates,
      reason: "The target is still within its release-age wait.",
    };
  }
  return update.pendingChecks === true
    ? {
        state: "unknown",
        ...dates,
        reason: "Renovate still reports pending checks.",
      }
    : {
        state: "ready",
        ...dates,
        reason: "The exact release passed its release-age wait.",
      };
}
