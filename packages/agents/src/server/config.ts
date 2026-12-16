import { defineConfig } from "@shepherdjerred/config";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { z } from "zod";

export type BearerScope =
  | "hub"
  | "device"
  | "macbook"
  | "service"
  | "scheduler";

export type BearerTokensConfig = Partial<Readonly<Record<BearerScope, string>>>;

export type TailscaleConfig = {
  readonly trustedProxies: readonly string[];
  readonly operatorLogins?: readonly string[] | undefined;
  readonly publicOrigin?: string | undefined;
  readonly required: boolean;
};

export type BrimArchiveConfig = {
  readonly home: string;
  readonly bucket: string;
  readonly ageIdentity: string;
  readonly endpointUrl: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
};

export type AgentsServerConfig = {
  readonly host: string;
  readonly port: number;
  readonly fixtureMode: boolean;
  readonly databaseUrl: string | undefined;
  readonly tokens: BearerTokensConfig;
  readonly tailscale: TailscaleConfig | undefined;
  readonly brimArchive: BrimArchiveConfig | undefined;
  readonly staticDir: string | undefined;
};

const nonEmpty = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1))
  .optional();

const RawEnvSchema = z.object({
  HOST: z.string().trim().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(7460),
  AGENTS_DATABASE_URL: nonEmpty,
  AGENTS_STATIC_DIR: nonEmpty,
  AGENTS_HUB_TOKEN: nonEmpty,
  BRIM_HUB_TOKEN: nonEmpty,
  AGENTS_DEVICE_TOKEN: nonEmpty,
  BRIM_DEVICE_TOKEN: nonEmpty,
  AGENTS_MACBOOK_PUBLISH_TOKEN: nonEmpty,
  BRIM_MACBOOK_PUBLISH_TOKEN: nonEmpty,
  AGENTS_SERVICE_TOKEN: nonEmpty,
  AGENTS_SCHEDULER_TOKEN: nonEmpty,
  BRIM_SCHEDULER_TOKEN: nonEmpty,
  TRUSTED_PROXIES: nonEmpty,
  OPERATOR_LOGINS: nonEmpty,
  PUBLIC_ORIGIN: z.url().optional(),
  REQUIRE_TAILSCALE_IDENTITY: z.enum(["true", "false", "1", "0"]).optional(),
  AGENTS_ARCHIVE_DIR: nonEmpty,
  BRIM_ARCHIVE_DIR: nonEmpty,
  BRIM_ARCHIVE_BUCKET: nonEmpty,
  BRIM_SYNC_AGE_IDENTITY: nonEmpty,
  AWS_ENDPOINT_URL_S3: z.url().optional(),
  AWS_REGION: nonEmpty,
  AWS_ACCESS_KEY_ID: nonEmpty,
  AWS_SECRET_ACCESS_KEY: nonEmpty,
  FEATURE_FLAGS_MODE: FeatureFlagModeSchema.optional(),
});

type ParsedEnv = z.infer<typeof RawEnvSchema>;

function splitCsv(raw: string | undefined): string[] {
  return raw === undefined
    ? []
    : raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
}

function emptyToUndefined(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const cleaned: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    cleaned[key] =
      value === undefined || value.trim().length === 0 ? undefined : value;
  }
  return cleaned;
}

function parseTokens(parsed: ParsedEnv): BearerTokensConfig {
  const entries: readonly (readonly [BearerScope, string | undefined])[] = [
    ["hub", parsed.AGENTS_HUB_TOKEN ?? parsed.BRIM_HUB_TOKEN],
    ["device", parsed.AGENTS_DEVICE_TOKEN ?? parsed.BRIM_DEVICE_TOKEN],
    [
      "macbook",
      parsed.AGENTS_MACBOOK_PUBLISH_TOKEN ?? parsed.BRIM_MACBOOK_PUBLISH_TOKEN,
    ],
    ["service", parsed.AGENTS_SERVICE_TOKEN],
    ["scheduler", parsed.AGENTS_SCHEDULER_TOKEN ?? parsed.BRIM_SCHEDULER_TOKEN],
  ];
  const tokens: Partial<Record<BearerScope, string>> = {};
  for (const [scope, token] of entries) {
    if (token !== undefined) tokens[scope] = token;
  }
  const values = Object.values(tokens);
  if (new Set(values).size !== values.length) {
    throw new Error("Configured bearer tokens must be distinct per scope");
  }
  return tokens;
}

function parseTailscale(parsed: ParsedEnv): TailscaleConfig | undefined {
  const trustedProxies = splitCsv(parsed.TRUSTED_PROXIES);
  if (trustedProxies.length === 0) return undefined;
  const operatorLogins = splitCsv(parsed.OPERATOR_LOGINS);
  return {
    trustedProxies,
    ...(operatorLogins.length > 0 ? { operatorLogins } : {}),
    ...(parsed.PUBLIC_ORIGIN === undefined
      ? {}
      : { publicOrigin: parsed.PUBLIC_ORIGIN }),
    required:
      parsed.REQUIRE_TAILSCALE_IDENTITY === "true" ||
      parsed.REQUIRE_TAILSCALE_IDENTITY === "1",
  };
}

function parseBrimArchive(parsed: ParsedEnv): BrimArchiveConfig | undefined {
  const home = parsed.AGENTS_ARCHIVE_DIR ?? parsed.BRIM_ARCHIVE_DIR;
  if (
    home === undefined ||
    parsed.BRIM_SYNC_AGE_IDENTITY === undefined ||
    parsed.AWS_ENDPOINT_URL_S3 === undefined ||
    parsed.AWS_REGION === undefined ||
    parsed.AWS_ACCESS_KEY_ID === undefined ||
    parsed.AWS_SECRET_ACCESS_KEY === undefined
  ) {
    return undefined;
  }
  return {
    home,
    bucket: parsed.BRIM_ARCHIVE_BUCKET ?? "brim-sessions",
    ageIdentity: parsed.BRIM_SYNC_AGE_IDENTITY,
    endpointUrl: parsed.AWS_ENDPOINT_URL_S3,
    region: parsed.AWS_REGION,
    accessKeyId: parsed.AWS_ACCESS_KEY_ID,
    secretAccessKey: parsed.AWS_SECRET_ACCESS_KEY,
  };
}

export function loadAgentsConfig(
  rawEnv: Readonly<Record<string, string | undefined>>,
  options?: { readonly fixtureMode?: boolean },
): AgentsServerConfig {
  const fixtureMode = options?.fixtureMode === true;
  const parsed = RawEnvSchema.parse(emptyToUndefined(rawEnv));

  if (!fixtureMode && parsed.AGENTS_DATABASE_URL === undefined) {
    throw new Error(
      "AGENTS_DATABASE_URL is required unless started with --fixture",
    );
  }

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    fixtureMode,
    databaseUrl: parsed.AGENTS_DATABASE_URL,
    tokens: parseTokens(parsed),
    tailscale: parseTailscale(parsed),
    brimArchive: parseBrimArchive(parsed),
    staticDir: parsed.AGENTS_STATIC_DIR,
  };
}

export async function initAgentsBehavior(
  rawEnv: Readonly<Record<string, string | undefined>> = Bun.env,
) {
  const parsed = RawEnvSchema.pick({ FEATURE_FLAGS_MODE: true }).parse(
    emptyToUndefined(rawEnv),
  );
  const flagsEnabled =
    parsed.FEATURE_FLAGS_MODE !== undefined &&
    parsed.FEATURE_FLAGS_MODE !== "disabled";
  if (flagsEnabled) {
    await initFeatureFlags({ environment: rawEnv });
  }
  const behavior = defineConfig({
    definition: {
      brimArchiveEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"] as const,
        default: true,
        names: { flag: "agents-brim-archive-enabled" },
      },
    },
    sources: flagsEnabled
      ? {
          flag: createFlagConfigSource({
            targetingKey: "agents",
            kinds: { brimArchiveEnabled: "boolean" },
          }),
        }
      : {},
    hooks: {
      onSourceError: () => {
        console.warn("Could not resolve agents flag source");
      },
    },
  });
  return {
    behavior,
    shutdown: async () => {
      if (flagsEnabled) await shutdownFeatureFlags();
    },
  };
}
