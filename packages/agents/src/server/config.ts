import { z } from "zod";
import type { RuntimeWorkerConfig } from "#domain/execution-runtime.ts";
import { parseRuntimeWorkersEnv } from "#infrastructure/runtime/herdr-runtime.ts";

export type BearerScope = "hub" | "device" | "service" | "scheduler";

export type BearerTokensConfig = Partial<Readonly<Record<BearerScope, string>>>;

export type TailscaleConfig = {
  readonly trustedProxies: readonly string[];
  readonly operatorLogins?: readonly string[] | undefined;
  readonly publicOrigin?: string | undefined;
  readonly required: boolean;
};

export type LlmGatewayConfig = {
  readonly adminUrl: string;
  readonly adminToken?: string | undefined;
};

export type S3ArchiveConfig = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region: string;
};

export type DispatchServerConfig = {
  readonly enabled: boolean;
  readonly autoIntakeEnabled: boolean;
  readonly workers: readonly RuntimeWorkerConfig[];
  readonly tailscaleSocks5Proxy: string | undefined;
  readonly trackerApiUrl: string | undefined;
};

export const REQUIRED_S3_ARCHIVE_ENV_VARS = [
  "S3_ENDPOINT",
  "LLM_ARCHIVE_S3_BUCKET",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
] as const;

export class AgentsStartupConfigError extends Error {
  readonly missingEnvVars: readonly string[];

  constructor(message: string, missingEnvVars: readonly string[] = []) {
    super(message);
    this.name = "AgentsStartupConfigError";
    this.missingEnvVars = missingEnvVars;
  }
}

export const DEFAULT_HUB_PUBLIC_ORIGIN = "https://hub.tailnet-1a49.ts.net";

export type AgentsServerConfig = {
  readonly host: string;
  readonly port: number;
  readonly fixtureMode: boolean;
  readonly databaseUrl: string | undefined;
  readonly tokens: BearerTokensConfig;
  readonly tailscale: TailscaleConfig | undefined;
  readonly hubPublicOrigin: string;
  readonly llmGateway: LlmGatewayConfig | undefined;
  readonly s3Archive: S3ArchiveConfig | undefined;
  readonly dispatch: DispatchServerConfig;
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
  HUB_PUBLIC_ORIGIN: z.url().optional(),
  AGENTS_HUB_TOKEN: nonEmpty,
  AGENTS_DEVICE_TOKEN: nonEmpty,
  AGENTS_SERVICE_TOKEN: nonEmpty,
  AGENTS_SCHEDULER_TOKEN: nonEmpty,
  TRUSTED_PROXIES: nonEmpty,
  OPERATOR_LOGINS: nonEmpty,
  PUBLIC_ORIGIN: z.url().optional(),
  REQUIRE_TAILSCALE_IDENTITY: z.enum(["true", "false", "1", "0"]).optional(),
  LLM_GATEWAY_ADMIN_URL: z.url().optional(),
  LLM_GATEWAY_ADMIN_TOKEN: nonEmpty,
  S3_ENDPOINT: z.url().optional(),
  AWS_ACCESS_KEY_ID: nonEmpty,
  AWS_SECRET_ACCESS_KEY: nonEmpty,
  LLM_ARCHIVE_S3_BUCKET: nonEmpty,
  AWS_REGION: nonEmpty,
  AGENTS_DISPATCHER_ENABLED: z.enum(["true", "false", "1", "0"]).optional(),
  AGENTS_DISPATCHER_AUTO_INTAKE_ENABLED: z
    .enum(["true", "false", "1", "0"])
    .optional(),
  HERDR_RUNTIME_WORKERS: nonEmpty,
  TAILSCALE_SOCKS5_PROXY: nonEmpty,
  TRACKER_API_URL: z.url().optional(),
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
    ["hub", parsed.AGENTS_HUB_TOKEN],
    ["device", parsed.AGENTS_DEVICE_TOKEN],
    ["service", parsed.AGENTS_SERVICE_TOKEN],
    ["scheduler", parsed.AGENTS_SCHEDULER_TOKEN],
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

function parseLlmGateway(parsed: ParsedEnv): LlmGatewayConfig | undefined {
  if (parsed.LLM_GATEWAY_ADMIN_URL === undefined) return undefined;
  return {
    adminUrl: parsed.LLM_GATEWAY_ADMIN_URL,
    ...(parsed.LLM_GATEWAY_ADMIN_TOKEN === undefined
      ? {}
      : { adminToken: parsed.LLM_GATEWAY_ADMIN_TOKEN }),
  };
}

function missingS3ArchiveEnvVars(parsed: ParsedEnv): string[] {
  return REQUIRED_S3_ARCHIVE_ENV_VARS.filter(
    (name) => parsed[name] === undefined,
  );
}

function parseS3Archive(parsed: ParsedEnv): S3ArchiveConfig | undefined {
  if (
    parsed.S3_ENDPOINT === undefined ||
    parsed.AWS_ACCESS_KEY_ID === undefined ||
    parsed.AWS_SECRET_ACCESS_KEY === undefined ||
    parsed.LLM_ARCHIVE_S3_BUCKET === undefined
  ) {
    return undefined;
  }
  return {
    endpoint: parsed.S3_ENDPOINT,
    bucket: parsed.LLM_ARCHIVE_S3_BUCKET,
    accessKeyId: parsed.AWS_ACCESS_KEY_ID,
    secretAccessKey: parsed.AWS_SECRET_ACCESS_KEY,
    region: parsed.AWS_REGION ?? "us-east-1",
  };
}

function parseBooleanFlag(
  value: "true" | "false" | "1" | "0" | undefined,
  defaultValue: boolean,
): boolean {
  if (value === undefined) return defaultValue;
  return value === "true" || value === "1";
}

function parseDispatchConfig(parsed: ParsedEnv): DispatchServerConfig {
  return {
    enabled: parseBooleanFlag(parsed.AGENTS_DISPATCHER_ENABLED, true),
    autoIntakeEnabled: parseBooleanFlag(
      parsed.AGENTS_DISPATCHER_AUTO_INTAKE_ENABLED,
      false,
    ),
    workers: parseRuntimeWorkersEnv(parsed.HERDR_RUNTIME_WORKERS),
    tailscaleSocks5Proxy: parsed.TAILSCALE_SOCKS5_PROXY,
    trackerApiUrl: parsed.TRACKER_API_URL?.replace(/\/+$/u, ""),
  };
}

export function loadAgentsConfig(
  rawEnv: Readonly<Record<string, string | undefined>>,
  options?: { readonly fixtureMode?: boolean },
): AgentsServerConfig {
  const fixtureMode = options?.fixtureMode === true;
  const parsed = RawEnvSchema.parse(emptyToUndefined(rawEnv));

  if (!fixtureMode && parsed.AGENTS_DATABASE_URL === undefined) {
    throw new AgentsStartupConfigError(
      "AGENTS_DATABASE_URL is required unless started with --fixture",
      ["AGENTS_DATABASE_URL"],
    );
  }

  const missingS3 = missingS3ArchiveEnvVars(parsed);
  if (!fixtureMode && missingS3.length > 0) {
    throw new AgentsStartupConfigError(
      `Missing required S3 archive environment variable(s) (${missingS3.join(", ")}) unless started with --fixture`,
      missingS3,
    );
  }

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    fixtureMode,
    databaseUrl: parsed.AGENTS_DATABASE_URL,
    tokens: parseTokens(parsed),
    tailscale: parseTailscale(parsed),
    hubPublicOrigin: (
      parsed.HUB_PUBLIC_ORIGIN ?? DEFAULT_HUB_PUBLIC_ORIGIN
    ).replace(/\/+$/u, ""),
    llmGateway: parseLlmGateway(parsed),
    s3Archive: parseS3Archive(parsed),
    dispatch: parseDispatchConfig(parsed),
  };
}
