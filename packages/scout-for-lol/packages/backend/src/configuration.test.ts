import { describe, test, expect, afterEach, vi } from "vitest";
import configuration, {
  parseOperationsTokenDigest,
  parseProductAnalyticsConfiguration,
  parseVoiceAssistantConfiguration,
  resetConfigurationForTests,
  resolveEnvironment,
} from "#src/configuration.ts";
import { canReachOpenAi } from "#src/configuration/inference.ts";
import { SCOUT_RUNTIME_ROLES } from "#src/configuration/runtime-role.ts";

Bun.env["TEMPORAL_NAMESPACE"] ??= "dev";

type TrackedKey =
  | "ENVIRONMENT"
  | "NODE_ENV"
  | "SCOUT_RUNTIME_ROLE"
  | "SCOUT_DEV_SKIP_REPORT_LAKE_FOLD"
  | "TEMPORAL_ADDRESS"
  | "TEMPORAL_NAMESPACE"
  | "TEMPORAL_SCHEDULE_RECONCILIATION"
  | "BB_ASK_MODEL"
  | "EXPLORE_MODEL"
  | "REPORT_DUCKDB_THREADS"
  | "REPORT_DUCKDB_MEMORY_LIMIT"
  | "REPORT_DUCKDB_TEMP_DIR"
  | "REPORT_DUCKDB_MAX_TEMP_SIZE";

function snapshotEnv(): Record<TrackedKey, string | undefined> {
  return {
    ENVIRONMENT: Bun.env["ENVIRONMENT"],
    NODE_ENV: Bun.env.NODE_ENV,
    SCOUT_RUNTIME_ROLE: Bun.env["SCOUT_RUNTIME_ROLE"],
    SCOUT_DEV_SKIP_REPORT_LAKE_FOLD: Bun.env["SCOUT_DEV_SKIP_REPORT_LAKE_FOLD"],
    TEMPORAL_ADDRESS: Bun.env["TEMPORAL_ADDRESS"],
    TEMPORAL_NAMESPACE: Bun.env["TEMPORAL_NAMESPACE"],
    TEMPORAL_SCHEDULE_RECONCILIATION:
      Bun.env["TEMPORAL_SCHEDULE_RECONCILIATION"],
    BB_ASK_MODEL: Bun.env["BB_ASK_MODEL"],
    EXPLORE_MODEL: Bun.env["EXPLORE_MODEL"],
    REPORT_DUCKDB_THREADS: Bun.env["REPORT_DUCKDB_THREADS"],
    REPORT_DUCKDB_MEMORY_LIMIT: Bun.env["REPORT_DUCKDB_MEMORY_LIMIT"],
    REPORT_DUCKDB_TEMP_DIR: Bun.env["REPORT_DUCKDB_TEMP_DIR"],
    REPORT_DUCKDB_MAX_TEMP_SIZE: Bun.env["REPORT_DUCKDB_MAX_TEMP_SIZE"],
  };
}

function restoreEnvKey(key: TrackedKey, value: string | undefined): void {
  if (value === undefined) {
    Reflect.deleteProperty(Bun.env, key);
  } else {
    Bun.env[key] = value;
  }
}

function restoreEnv(snapshot: Record<TrackedKey, string | undefined>) {
  for (const key of Object.keys(snapshot)) {
    if (
      key === "ENVIRONMENT" ||
      key === "NODE_ENV" ||
      key === "SCOUT_RUNTIME_ROLE" ||
      key === "SCOUT_DEV_SKIP_REPORT_LAKE_FOLD" ||
      key === "TEMPORAL_ADDRESS" ||
      key === "TEMPORAL_NAMESPACE" ||
      key === "TEMPORAL_SCHEDULE_RECONCILIATION" ||
      key === "BB_ASK_MODEL" ||
      key === "EXPLORE_MODEL" ||
      key === "REPORT_DUCKDB_THREADS" ||
      key === "REPORT_DUCKDB_MEMORY_LIMIT" ||
      key === "REPORT_DUCKDB_TEMP_DIR" ||
      key === "REPORT_DUCKDB_MAX_TEMP_SIZE"
    ) {
      restoreEnvKey(key, snapshot[key]);
    }
  }
  resetConfigurationForTests();
}

describe("Errors DSN", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigurationForTests();
  });

  test.each([
    ["neither", undefined, undefined, undefined],
    ["old only", undefined, "http://old@errors.invalid/2", "old"],
    ["new only", "http://new@errors.invalid/1", undefined, "new"],
    [
      "both",
      "http://new@errors.invalid/1",
      "http://old@errors.invalid/2",
      "new",
    ],
    ["new empty", "", "http://old@errors.invalid/2", "old"],
  ])("%s", (_name, newValue, oldValue, expectedKey) => {
    vi.stubEnv("ERRORS_DSN", newValue);
    vi.stubEnv("BUGSINK_DSN", oldValue);
    resetConfigurationForTests();
    const dsn = configuration.bugsinkDsn;
    expect(dsn === undefined ? undefined : new URL(dsn).username).toBe(
      expectedKey,
    );
  });
});

describe("resolveEnvironment", () => {
  const initial = snapshotEnv();

  afterEach(() => {
    restoreEnv(initial);
  });

  test("returns parsed value for each valid enum", () => {
    for (const value of ["dev", "beta", "prod"] as const) {
      Bun.env["ENVIRONMENT"] = value;
      expect(resolveEnvironment()).toBe(value);
    }
  });

  test("falls back to 'dev' when ENVIRONMENT is unset", () => {
    delete Bun.env["ENVIRONMENT"];
    expect(resolveEnvironment()).toBe("dev");
  });

  test("throws on invalid value under NODE_ENV=test", () => {
    Bun.env["ENVIRONMENT"] = "production"; // not in the enum
    Bun.env.NODE_ENV = "test";
    expect(() => resolveEnvironment()).toThrow(/Invalid ENVIRONMENT/);
  });

  test("throws on invalid value when not in test mode", () => {
    Bun.env["ENVIRONMENT"] = "production";
    Bun.env.NODE_ENV = "development";
    expect(() => resolveEnvironment()).toThrow(/Invalid ENVIRONMENT/);
  });
});

describe("parseProductAnalyticsConfiguration", () => {
  const complete = {
    projectToken: "phc_test",
    apiHost: "http://analytics-ingest.analytics.svc.cluster.local:7461",
    siteKey: "scout-beta",
    siteHostname: "beta.scout-for-lol.com",
  };

  test("keeps development analytics disabled even with configuration", () => {
    expect(parseProductAnalyticsConfiguration("dev", complete)).toBeUndefined();
  });

  test.each(["beta", "prod"] as const)(
    "requires complete configuration in %s",
    (environment) => {
      expect(() =>
        parseProductAnalyticsConfiguration(environment, {
          ...complete,
          projectToken: undefined,
        }),
      ).toThrow(/Complete analytics configuration/);
    },
  );

  test.each(["beta", "prod"] as const)(
    "accepts complete configuration in %s",
    (environment) => {
      expect(parseProductAnalyticsConfiguration(environment, complete)).toEqual(
        complete,
      );
    },
  );
});

describe("local runtime flags", () => {
  const initial = snapshotEnv();

  afterEach(() => {
    restoreEnv(initial);
  });

  test("defaults to the combined runtime role", () => {
    Bun.env["ENVIRONMENT"] = "dev";
    delete Bun.env["SCOUT_RUNTIME_ROLE"];
    resetConfigurationForTests();

    expect(configuration.runtimeRole).toBe("combined");
    expect(configuration.skipReportLakeFold).toBe(false);
    expect(configuration.temporalAddress).toBeUndefined();
    expect(configuration.temporalNamespace).toBe("dev");
  });

  test("lets a secondary development instance run the gatewayless role", () => {
    Bun.env["ENVIRONMENT"] = "dev";
    Bun.env["SCOUT_RUNTIME_ROLE"] = "application";
    Bun.env["SCOUT_DEV_SKIP_REPORT_LAKE_FOLD"] = "true";
    resetConfigurationForTests();

    expect(configuration.runtimeRole).toBe("application");
    expect(configuration.skipReportLakeFold).toBe(true);
  });

  test("accepts every hosted runtime role in beta", () => {
    Bun.env["ENVIRONMENT"] = "beta";
    Bun.env["TEMPORAL_NAMESPACE"] = "beta";
    for (const role of SCOUT_RUNTIME_ROLES.filter(
      (candidate) => candidate !== "combined",
    )) {
      Bun.env["SCOUT_RUNTIME_ROLE"] = role;
      resetConfigurationForTests();
      expect(configuration.runtimeRole).toBe(role);
    }
  });

  test("refuses the combined role and an unset role outside development", () => {
    Bun.env["ENVIRONMENT"] = "prod";
    Bun.env["TEMPORAL_NAMESPACE"] = "prod";
    Bun.env["SCOUT_RUNTIME_ROLE"] = "combined";
    resetConfigurationForTests();
    expect(() => configuration.runtimeRole).toThrow(/development-only/);

    delete Bun.env["SCOUT_RUNTIME_ROLE"];
    resetConfigurationForTests();
    expect(() => configuration.runtimeRole).toThrow(
      /SCOUT_RUNTIME_ROLE must be set in prod/,
    );
  });

  test("requires an active Temporal namespace", () => {
    delete Bun.env["TEMPORAL_NAMESPACE"];
    resetConfigurationForTests();

    expect(() => configuration.temporalNamespace).toThrow(
      /TEMPORAL_NAMESPACE.*required/,
    );
  });

  test("rejects default as an active Temporal namespace", () => {
    Bun.env["TEMPORAL_NAMESPACE"] = "default";
    resetConfigurationForTests();

    expect(() => configuration.temporalNamespace).toThrow();
  });

  test("requires the active Temporal namespace to match the Scout stage", () => {
    Bun.env["ENVIRONMENT"] = "beta";
    Bun.env["TEMPORAL_NAMESPACE"] = "prod";
    Bun.env["SCOUT_RUNTIME_ROLE"] = "application";
    resetConfigurationForTests();

    expect(() => configuration.temporalNamespace).toThrow(
      /TEMPORAL_NAMESPACE=prod must match ENVIRONMENT=beta/,
    );
  });

  test("parses schedule reconciliation mode", () => {
    Bun.env["TEMPORAL_SCHEDULE_RECONCILIATION"] = "disabled";
    resetConfigurationForTests();
    expect(configuration.temporalScheduleReconciliation).toBe("disabled");

    Bun.env["TEMPORAL_SCHEDULE_RECONCILIATION"] = "invalid";
    resetConfigurationForTests();
    expect(() => configuration.temporalScheduleReconciliation).toThrow();

    Bun.env["TEMPORAL_SCHEDULE_RECONCILIATION"] = "auto";
    resetConfigurationForTests();
    expect(configuration.temporalScheduleReconciliation).toBe("auto");
  });

  test("rejects an unrecognised runtime role loudly", () => {
    Bun.env["ENVIRONMENT"] = "dev";
    Bun.env["SCOUT_RUNTIME_ROLE"] = "aplication";
    resetConfigurationForTests();

    // A typo'd role that silently fell back to `combined` would put a second
    // gateway connection and a second report-lake writer into the cluster.
    expect(() => configuration.runtimeRole).toThrow(
      /Invalid SCOUT_RUNTIME_ROLE="aplication", expected one of: combined, application, gateway, activity-worker/,
    );
  });

  test("rejects skipping the boot report-lake fold outside development", () => {
    Bun.env["ENVIRONMENT"] = "beta";
    Bun.env["TEMPORAL_NAMESPACE"] = "beta";
    Bun.env["SCOUT_RUNTIME_ROLE"] = "application";
    Bun.env["SCOUT_DEV_SKIP_REPORT_LAKE_FOLD"] = "true";
    resetConfigurationForTests();

    expect(() => configuration.skipReportLakeFold).toThrow(
      /may only be set in environment=dev/,
    );
  });

  test("defaults Scout Explore to GPT-5.6 Luna and accepts an override", () => {
    delete Bun.env["EXPLORE_MODEL"];
    resetConfigurationForTests();
    expect(configuration.exploreModel).toBe("gpt-6-luna");

    Bun.env["EXPLORE_MODEL"] = "gpt-5.6-terra";
    resetConfigurationForTests();
    expect(configuration.exploreModel).toBe("gpt-5.6-terra");
  });
});

describe("report DuckDB configuration", () => {
  const initial = snapshotEnv();

  afterEach(() => {
    restoreEnv(initial);
  });

  test("defaults to the plan's query resources and bounded spill", () => {
    delete Bun.env["REPORT_DUCKDB_THREADS"];
    delete Bun.env["REPORT_DUCKDB_MEMORY_LIMIT"];
    delete Bun.env["REPORT_DUCKDB_TEMP_DIR"];
    delete Bun.env["REPORT_DUCKDB_MAX_TEMP_SIZE"];
    resetConfigurationForTests();

    expect(configuration.reportDuckDbThreads).toBe(4);
    expect(configuration.reportDuckDbMemoryLimit).toBe("3GB");
    expect(configuration.reportDuckDbTempDir).toBeUndefined();
    expect(configuration.reportDuckDbMaxTempSize).toBe("7GiB");
  });

  test("reads the configured resource and spill limits", () => {
    Bun.env["REPORT_DUCKDB_THREADS"] = "4";
    Bun.env["REPORT_DUCKDB_MEMORY_LIMIT"] = "3GB";
    Bun.env["REPORT_DUCKDB_TEMP_DIR"] = "/scratch/duckdb";
    Bun.env["REPORT_DUCKDB_MAX_TEMP_SIZE"] = "7GiB";
    resetConfigurationForTests();

    expect(configuration.reportDuckDbThreads).toBe(4);
    expect(configuration.reportDuckDbMemoryLimit).toBe("3GB");
    expect(configuration.reportDuckDbTempDir).toBe("/scratch/duckdb");
    expect(configuration.reportDuckDbMaxTempSize).toBe("7GiB");
  });
});

describe("canReachOpenAi", () => {
  test("a gateway virtual key alone configures inference", () => {
    expect(
      canReachOpenAi({
        gateway: { url: "http://llm-gateway.test:7480", apiKey: "vk" },
      }),
    ).toBe(true);
  });

  test("a direct OpenAI key still configures inference without a gateway", () => {
    expect(canReachOpenAi({ openai: { apiKey: "sk-test" } })).toBe(true);
  });

  test("Anthropic credentials alone do not reach Scout's OpenAI models", () => {
    expect(canReachOpenAi({ anthropic: { kind: "apiKey", apiKey: "k" } })).toBe(
      false,
    );
    expect(canReachOpenAi({})).toBe(false);
  });
});

describe("parseVoiceAssistantConfiguration", () => {
  test("defaults to the production asset path with no credential", () => {
    const config = parseVoiceAssistantConfiguration({
      openAiApiKey: undefined,
      openAiApiKeyFile: undefined,
      assetsDir: undefined,
      kwsRuntime: undefined,
    });
    expect(config).toEqual({
      assetsDir: "/opt/scout/voice",
      kwsRuntime: "auto",
    });
  });

  // Activation is the `voice_assistant_enabled` feature flag, so a missing
  // credential is a runtime answer ("not configured here"), never a parse or
  // boot failure — a deployment that will not serve voice simply omits it.
  test("a missing credential parses cleanly instead of throwing", () => {
    expect(() =>
      parseVoiceAssistantConfiguration({
        openAiApiKey: undefined,
        openAiApiKeyFile: undefined,
        assetsDir: "/tmp/voice",
        kwsRuntime: "wasm",
      }),
    ).not.toThrow();
  });

  test("accepts a complete configuration", () => {
    const config = parseVoiceAssistantConfiguration({
      openAiApiKey: "sk-test",
      openAiApiKeyFile: undefined,
      assetsDir: "/tmp/voice",
      kwsRuntime: "wasm",
    });
    expect(config).toEqual({
      openAiApiKey: "sk-test",
      assetsDir: "/tmp/voice",
      kwsRuntime: "wasm",
    });
  });

  test("a present invalid runtime throws instead of falling back", () => {
    expect(() =>
      parseVoiceAssistantConfiguration({
        openAiApiKey: undefined,
        openAiApiKeyFile: undefined,
        assetsDir: undefined,
        kwsRuntime: "gpu",
      }),
    ).toThrow();
  });
});

describe("parseOperationsTokenDigest", () => {
  test("absence means no machine credential", () => {
    expect(parseOperationsTokenDigest(undefined)).toBeUndefined();
  });

  test("a sop_ token is reduced to its SHA-256 digest", () => {
    const token = `sop_${"Z9_-".repeat(11)}`;
    expect(parseOperationsTokenDigest(token)).toBe(
      new Bun.CryptoHasher("sha256").update(token).digest("hex"),
    );
  });

  test.each([
    ["a token from another scheme", `sct_${"a".repeat(43)}`],
    ["a truncated token", "sop_short"],
    ["a token with whitespace", `sop_${"a".repeat(42)} `],
  ])("%s throws instead of disabling the API", (_name, value) => {
    expect(() => parseOperationsTokenDigest(value)).toThrow(
      /SCOUT_OPERATIONS_TOKEN/,
    );
  });
});
