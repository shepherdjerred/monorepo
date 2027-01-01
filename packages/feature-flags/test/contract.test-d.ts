/**
 * Compile-time contract type pins for `@shepherdjerred/feature-flags`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/feature-flags`
 * (`tsrs --noEmit`). Pins flag evaluation signatures, managed boolean vs variant
 * key separation, Zod-inferred reason/error unions, and the configuration union.
 */

import { assertType, expectTypeOf } from "vitest";
import type { z } from "zod";
import {
  isEnabled,
  numberValue,
  refreshFlagSnapshot,
  shutdownFeatureFlags,
  stringValue,
  type initFeatureFlags,
  type InitFeatureFlagsOptions,
} from "@shepherdjerred/feature-flags";
import {
  parseFlagsDeployment,
  validateFlagsUrl,
  type FeatureFlagConfiguration,
  type FeatureFlagConfigurationSchema,
  type FeatureFlagMode,
  type FeatureFlagModeSchema,
  type FlagsTransport,
  type FlagsTransportSchema,
  type ParsedFlagsDeployment,
} from "@shepherdjerred/feature-flags/config/schema.ts";
import {
  isAbsent,
  type FlagAttributes,
  type FlagErrorCode,
  type FlagErrorCodeSchema,
  type FlagEvaluationOptions,
  type FlagNotFoundError,
  type FlagReason,
  type FlagReasonSchema,
  type FlagResult,
} from "@shepherdjerred/feature-flags/flag-result.ts";
import type {
  ManagedBooleanFlagKey,
  ManagedVariantFlagKey,
} from "@shepherdjerred/feature-flags/managed-flag-keys.generated.ts";

export function assertFeatureFlagContracts(): void {
  expectTypeOf<typeof initFeatureFlags>().toEqualTypeOf<
    (options?: InitFeatureFlagsOptions) => Promise<void>
  >();
  expectTypeOf(refreshFlagSnapshot).returns.toEqualTypeOf<Promise<boolean>>();
  expectTypeOf(shutdownFeatureFlags).returns.toEqualTypeOf<Promise<void>>();

  expectTypeOf(isEnabled).parameters.toEqualTypeOf<
    [key: ManagedBooleanFlagKey, options: FlagEvaluationOptions<boolean>]
  >();
  expectTypeOf(isEnabled).returns.toEqualTypeOf<Promise<FlagResult<boolean>>>();

  expectTypeOf(stringValue).parameters.toEqualTypeOf<
    [key: ManagedVariantFlagKey, options: FlagEvaluationOptions<string>]
  >();
  expectTypeOf(stringValue).returns.toEqualTypeOf<
    Promise<FlagResult<string>>
  >();

  expectTypeOf(numberValue).parameters.toEqualTypeOf<
    [key: ManagedVariantFlagKey, options: FlagEvaluationOptions<number>]
  >();
  expectTypeOf(numberValue).returns.toEqualTypeOf<
    Promise<FlagResult<number>>
  >();

  expectTypeOf<z.infer<typeof FlagReasonSchema>>().toEqualTypeOf<FlagReason>();
  expectTypeOf<
    z.infer<typeof FlagErrorCodeSchema>
  >().toEqualTypeOf<FlagErrorCode>();
  expectTypeOf(isAbsent).returns.toEqualTypeOf<boolean>();
  expectTypeOf<FlagNotFoundError["flagKey"]>().toEqualTypeOf<string>();

  expectTypeOf<
    z.infer<typeof FeatureFlagModeSchema>
  >().toEqualTypeOf<FeatureFlagMode>();
  expectTypeOf<FeatureFlagMode>().toEqualTypeOf<
    "flags" | "static" | "disabled"
  >();
  expectTypeOf<
    z.infer<typeof FlagsTransportSchema>
  >().toEqualTypeOf<FlagsTransport>();
  expectTypeOf<FlagsTransport>().toEqualTypeOf<"rest" | "trpc">();
  expectTypeOf<
    z.infer<typeof FeatureFlagConfigurationSchema>
  >().toEqualTypeOf<FeatureFlagConfiguration>();
  expectTypeOf(parseFlagsDeployment).returns.toEqualTypeOf<
    ParsedFlagsDeployment | undefined
  >();
  expectTypeOf(validateFlagsUrl).returns.toEqualTypeOf<string | undefined>();
}

export function assertExhaustiveFlagConfig(
  config: FeatureFlagConfiguration,
): string {
  switch (config.mode) {
    case "flags":
      return config.deployment;
    case "static":
      return String(Object.keys(config.overrides).length);
    case "disabled":
      return "disabled";
    default: {
      const exhaustive: never = config;
      return exhaustive;
    }
  }
}

export async function assertInvalidFeatureFlagInputsRejected(): Promise<void> {
  // @ts-expect-error — undeclared flag key must be rejected at compile time
  await isEnabled("nonexistent-flag-key", {
    default: false,
    targetingKey: "u1",
  });

  // @ts-expect-error — variant flag key cannot be passed to boolean isEnabled
  await isEnabled("delivery-executor-concurrency", {
    default: false,
    targetingKey: "u1",
  });

  // @ts-expect-error — boolean flag key cannot be passed to variant stringValue
  await stringValue("delivery-writes-enabled", {
    default: "x",
    targetingKey: "u1",
  });

  // @ts-expect-error — FlagAttributes only accepts scalar primitives
  assertType<FlagAttributes>({ nested: { a: 1 } });

  // @ts-expect-error — FlagEvaluationOptions requires targetingKey
  await isEnabled("delivery-writes-enabled", { default: false });

  // @ts-expect-error — FeatureFlagConfiguration.mode rejects "remote"
  assertType<FeatureFlagConfiguration>({ mode: "remote" });
}
