import {
  ScoutClientUpgradeRequiredSchema,
  type ScoutClientUpgradeRequired,
} from "@scout-for-lol/data";
import { z } from "zod";
import { scoutClientMinimumVersion } from "#src/config/dynamic.ts";

/** A strict semantic version, as a Scout Client reports its own build. */
const SemanticVersionSchema = z
  .string()
  .regex(
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i,
  );

/**
 * The typed refusal for a Scout Client build older than the configured
 * minimum, or `null` when the build is supported.
 *
 * A version that is not a semantic version cannot be shown to meet the
 * minimum, so it is refused the same way: every released build reports its
 * Cargo package version.
 */
export function clientUpgradeRequired(
  appVersion: string,
): ScoutClientUpgradeRequired | null {
  const minimumVersion = scoutClientMinimumVersion();
  const supported =
    SemanticVersionSchema.safeParse(appVersion).success &&
    Bun.semver.order(appVersion, minimumVersion) >= 0;
  return supported
    ? null
    : ScoutClientUpgradeRequiredSchema.parse({
        error: "client_upgrade_required",
        minimumVersion,
      });
}
