import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { z } from "zod";

function emptyToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

const OriginSchema = z
  .url()
  .refine((value) => new URL(value).origin === value, {
    error: "must be an origin: scheme, host and optional port, no path",
  });

/** Credentials, listeners and public origins, independent of service startup. */
export const BootstrapSchema = z.object({
  DATABASE_URL: z.url(),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(7440),
  S3_ENDPOINT: z.url(),
  S3_BUCKET: z.string().min(1).default("artifacts-blobs"),
  S3_REGION: z.string().min(1).default("us-east-1"),
  AWS_ACCESS_KEY_ID: z.string().min(1),
  AWS_SECRET_ACCESS_KEY: z.string().min(1),
  /** `https://artifacts.tailnet-1a49.ts.net`: the UI, `/trpc`, `/api`, `/agent`. */
  ARTIFACTS_APP_ORIGIN: OriginSchema,
  /** `https://artifacts-content.tailnet-1a49.ts.net`: sandboxed content. */
  ARTIFACTS_CONTENT_ORIGIN: OriginSchema,
  /** Iris's limited token; without it only a Tailscale login is accepted. */
  ARTIFACTS_ASSISTANT_TOKEN: z.preprocess(
    emptyToUndefined,
    z.string().min(32).optional(),
  ),
  ARTIFACTS_CLIENT_ROOT: z.preprocess(
    emptyToUndefined,
    z.string().min(1).optional(),
  ),
  ARTIFACTS_BRIDGE_PATH: z.preprocess(
    emptyToUndefined,
    z.string().min(1).optional(),
  ),
  ARTIFACTS_VIEWER_DIR: z.preprocess(
    emptyToUndefined,
    z.string().min(1).optional(),
  ),
  AGENTS_API_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  AGENTS_SERVICE_TOKEN: z.preprocess(
    emptyToUndefined,
    z.string().min(1).optional(),
  ),
  TRACKER_API_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  INCIDENTS_API_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  FEATURE_FLAGS_MODE: z.preprocess(
    emptyToUndefined,
    FeatureFlagModeSchema.optional(),
  ),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export const ARTIFACTS_SMOKE_ENV: Readonly<Record<string, string>> = {
  HOST: "127.0.0.1",
  PORT: "0",
  DATABASE_URL: "postgresql://smoke:smoke@127.0.0.1:15432/artifacts",
  S3_ENDPOINT: "http://127.0.0.1:19000",
  AWS_ACCESS_KEY_ID: "smoke",
  AWS_SECRET_ACCESS_KEY: "smoke",
  ARTIFACTS_APP_ORIGIN: "http://artifacts.smoke.test",
  ARTIFACTS_CONTENT_ORIGIN: "http://artifacts-content.smoke.test",
  ARTIFACTS_OPERATOR_LOGINS: "smoke@example.test",
  ENVIRONMENT: "test",
  FEATURE_FLAGS_MODE: "disabled",
};
