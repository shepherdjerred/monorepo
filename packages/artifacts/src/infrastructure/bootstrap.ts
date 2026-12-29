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
  AGENTS_API_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  AGENTS_SERVICE_TOKEN: z.preprocess(
    emptyToUndefined,
    z.string().min(1).optional(),
  ),
  FEATURE_FLAGS_MODE: z.preprocess(
    emptyToUndefined,
    FeatureFlagModeSchema.optional(),
  ),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;
