import { describe, expect, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { flagDeployments } from "./deployments.ts";
import generatedJsonSchemas from "./flag-value-schemas.generated.json" with { type: "json" };
import {
  MODEL_ROUTE_KEYWORD,
  ModelIdSchema,
  modelIdFor,
  ModelRouteSchema,
  type ModelRoute,
} from "./flag-value-spec.ts";
import {
  decodeVariantValue,
  encodeVariantValue,
  flagValueEncoding,
  flagValueJsonSchemas,
  flagValueKind,
  flagValueSchema,
  flagValueSchemas,
  validateVariantValue,
  VariantValueError,
} from "./flag-value-schemas.ts";
import { managedFlagInventory } from "./managed-flag-inventory.ts";
import {
  MANAGED_VARIANT_FLAG_KEYS,
  ManagedVariantFlagKeySchema,
} from "./managed-flag-keys.generated.ts";
import { projectDeploymentFlags } from "./project-deployment.ts";

function declaredVariantValues(): {
  key: string;
  where: string;
  raw: string;
}[] {
  const values = managedFlagInventory.flags.flatMap((flag) =>
    flag.type === "variant"
      ? [{ key: flag.key, where: "default", raw: flag.default }]
      : [],
  );
  for (const environment of managedFlagInventory.environments) {
    for (const override of environment.overrides) {
      if (override.type === "variant") {
        values.push({
          key: override.key,
          where: `${environment.key} override`,
          raw: override.default,
        });
      }
    }
  }
  for (const deployment of flagDeployments) {
    for (const flag of projectDeploymentFlags(deployment)) {
      if (flag.type === "variant") {
        values.push({
          key: flag.key,
          where: `${deployment.id} projection`,
          raw: flag.value,
        });
      }
    }
  }
  return values;
}

describe("flagValueSchemas", () => {
  test("registers exactly the managed variant keys", () => {
    expect(Object.keys(flagValueSchemas).toSorted()).toEqual(
      [...MANAGED_VARIANT_FLAG_KEYS].toSorted(),
    );
  });

  test("every declared default, override, and projected value decodes", () => {
    const failures = declaredVariantValues().flatMap(({ key, where, raw }) => {
      const result = validateVariantValue(
        ManagedVariantFlagKeySchema.parse(key),
        raw,
      );
      return result.ok ? [] : [{ key, where, raw, issues: result.issues }];
    });
    expect(failures).toEqual([]);
  });

  test("encode/decode round-trips every declared value", () => {
    for (const { key, raw } of declaredVariantValues()) {
      const flag = ManagedVariantFlagKeySchema.parse(key);
      const decoded = decodeVariantValue(flag, raw);
      const encoded = encodeVariantValue(flag, decoded);
      expect(decodeVariantValue(flag, encoded)).toEqual(decoded);
      expect(encodeVariantValue(flag, decodeVariantValue(flag, encoded))).toBe(
        encoded,
      );
    }
  });

  test("decodes each encoding to a typed value", () => {
    const logins: string[] = decodeVariantValue(
      "delivery-operator-logins",
      '["operator@example.com"]',
    );
    const lease: number = decodeVariantValue("delivery-lease-seconds", "900");
    const mode: "observe" | "enforce" = decodeVariantValue(
      "scout-riot-budget-mode",
      "enforce",
    );
    const mail = decodeVariantValue("mail-settings", "{}");
    expect(logins).toEqual(["operator@example.com"]);
    expect(lease).toBe(900);
    expect(mode).toBe("enforce");
    expect(mail).toEqual({
      retentionDays: 30,
      maxPerClientPerTenMinutes: 200,
      allowCleartextSmtpAuth: false,
    });
    expectTypeOf(
      decodeVariantValue("delivery-lease-seconds", "900"),
    ).toEqualTypeOf<number>();
    expectTypeOf(
      decodeVariantValue("storm-forum-season", "auto"),
    ).not.toEqualTypeOf<string>();
  });

  test("accepts empty values that mean none for allowlists and admins", () => {
    expect(validateVariantValue("explore-guild-allowlist", "")).toEqual({
      ok: true,
    });
    expect(validateVariantValue("karma-admin-user-id", "")).toEqual({
      ok: true,
    });
    expect(validateVariantValue("karma-admin-user-id", "abc").ok).toBe(false);
  });

  test("accepts auto and explicit providers for incident takeover", () => {
    for (const raw of [
      "auto",
      "claude-code",
      "codex",
      "antigravity",
      "grok",
      "muse",
    ]) {
      expect(
        validateVariantValue(
          "alert-dashboard-incidents-takeover-provider",
          raw,
        ),
      ).toEqual({ ok: true });
    }
    expect(
      decodeVariantValue("alert-dashboard-incidents-takeover-provider", "auto"),
    ).toBe("auto");
    expect(
      validateVariantValue(
        "alert-dashboard-incidents-takeover-provider",
        "unknown-provider",
      ).ok,
    ).toBe(false);
  });

  test("defaults the SeaweedFS lifecycle sweep to report-only across every bucket", () => {
    expect(
      decodeVariantValue("seaweedfs-lifecycle-enforcer-mode", "report"),
    ).toBe("report");
    expect(
      decodeVariantValue("seaweedfs-lifecycle-enforcer-max-deletes", "20000"),
    ).toBe(20_000);
    for (const raw of ["*", "ci-handoff", "ci-handoff, sjer-red,cook"]) {
      expect(
        validateVariantValue("seaweedfs-lifecycle-enforcer-buckets", raw),
      ).toEqual({ ok: true });
    }
  });

  test("encodes canonically", () => {
    expect(encodeVariantValue("delivery-lease-seconds", 900)).toBe("900");
    expect(
      encodeVariantValue("scout-participant-crawl-utilisation-target", 0.25),
    ).toBe("0.25");
    expect(
      encodeVariantValue("delivery-operator-logins", ["a@example.com"]),
    ).toBe('["a@example.com"]');
    expect(encodeVariantValue("mail-settings", { retentionDays: 7 })).toBe(
      '{"retentionDays":7,"maxPerClientPerTenMinutes":200,"allowCleartextSmtpAuth":false}',
    );
    expect(() => encodeVariantValue("delivery-lease-seconds", 30)).toThrow(
      VariantValueError,
    );
  });

  test.each([
    ["delivery-lease-seconds", "30", ""],
    // Shorter than the archives' own minimum age.
    ["delivery-rollback-window-days", "7", ""],
    ["delivery-lease-seconds", " 900", ""],
    ["delivery-lease-seconds", "9e999", ""],
    ["delivery-lease-seconds", "0x10", ""],
    ["delivery-executor-concurrency", "4.5", ""],
    ["delivery-operator-logins", "operator@example.com", ""],
    ["delivery-operator-logins", '["ok",""]', "/1"],
    ["media-shared-discord-channel-id", "general", ""],
    ["media-email-sender", "not-an-email", ""],
    ["storm-forum-season", "monsoon", ""],
    ["scout-report-ai-model", " gpt-6-luna", ""],
    ["scout-riot-budget-mode", "block", ""],
    ["scout-participant-crawl-utilisation-target", "1.5", ""],
    ["scout-participant-crawl-utilisation-target", "-0.1", ""],
    ["scout-participant-crawl-utilisation-target", "half", ""],
    ["scout-client-minimum-version", "1.0", ""],
    ["temporal-email-sender", "Deps <deps@>", ""],
    ["explore-guild-allowlist", "123,abc", ""],
    ["temporal-agent-chat-photon-owners", "a,,b", ""],
    ["delivery-artifact-retention-mode", "purge", ""],
    ["delivery-artifact-retention-max-deletes", "2001", ""],
    ["delivery-artifact-retention-max-delete-bytes", "0", ""],
    ["seaweedfs-lifecycle-enforcer-mode", "purge", ""],
    ["seaweedfs-lifecycle-enforcer-mode", "", ""],
    ["seaweedfs-lifecycle-enforcer-max-deletes", "0", ""],
    ["seaweedfs-lifecycle-enforcer-max-deletes", "1000001", ""],
    ["seaweedfs-lifecycle-enforcer-buckets", "", ""],
    ["seaweedfs-lifecycle-enforcer-buckets", "ci-handoff,", ""],
    ["seaweedfs-lifecycle-enforcer-buckets", "CI_Handoff", ""],
    [
      "scout-explore-quota-limits",
      '{"userMinute":4,"userHour":30,"userDay":100,"userWeek":300,"globalHour":10,"globalDay":600,"globalWeek":2000}',
      "/userHour",
    ],
    [
      "scout-explore-spend-policy",
      '{"globalMonthlyMicros":-1,"userMonthlyMicros":1,"turnMicros":1}',
      "/globalMonthlyMicros",
    ],
    [
      "the-storm-reddit-outreach-settings",
      '{"subreddits":["ok_name","x"],"maxPostAgeHours":1,"maxPostsPerSweep":1,"maxRepliesPerSweep":0,"maxRepliesPerDay":0}',
      "/subreddits/1",
    ],
    [
      "temporal-code-review-settings",
      '{"weights":{"codex":1,"copilot":1}}',
      "/weights",
    ],
    ["mail-settings", '{"retentionDays":0}', "/retentionDays"],
    ["mail-settings", "{", ""],
  ] as const)("rejects %s = %s at path %j", (key, raw, path) => {
    const result = validateVariantValue(key, raw);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues.map((issue) => issue.path)).toContain(path);
    for (const issue of result.issues) {
      expect(issue.message.length).toBeGreaterThan(0);
    }
    expect(() => decodeVariantValue(key, raw)).toThrow(VariantValueError);
  });

  test("VariantValueError names the key, path, and message", () => {
    try {
      decodeVariantValue("mail-settings", '{"retentionDays":0}');
      throw new Error("expected decode to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(VariantValueError);
      if (!(error instanceof VariantValueError)) return;
      expect(error.key).toBe("mail-settings");
      expect(error.message).toContain('"mail-settings"');
      expect(error.message).toContain("/retentionDays:");
    }
  });
});

describe("flagValueSchema", () => {
  test("string keys accept the string and reject other types", () => {
    const schema = flagValueSchema("scout-riot-budget-mode");
    expect(schema.parse("observe")).toBe("observe");
    expect(schema.safeParse("block").success).toBe(false);
    expect(schema.safeParse(1).success).toBe(false);
  });

  test("number keys accept numbers and decimal strings like the coercing consumers", () => {
    const schema = flagValueSchema("delivery-lease-seconds");
    expect(schema.parse(900)).toBe(900);
    expect(schema.parse("900")).toBe(900);
    expect(schema.safeParse(30).success).toBe(false);
    expect(schema.safeParse("").success).toBe(false);
    expect(schema.safeParse("nine hundred").success).toBe(false);
  });

  test("the crawl utilisation target is a fraction, zero and one included", () => {
    const schema = flagValueSchema(
      "scout-participant-crawl-utilisation-target",
    );
    expect(schema.parse(0)).toBe(0);
    expect(schema.parse("0.85")).toBe(0.85);
    expect(schema.parse(1)).toBe(1);
    expect(schema.safeParse(1.01).success).toBe(false);
  });

  test("json keys accept JSON text and decoded defaults like StringListSchema", () => {
    const schema = flagValueSchema("delivery-operator-logins");
    expect(schema.parse("[]")).toEqual([]);
    expect(schema.parse('["operator@example.com"]')).toEqual([
      "operator@example.com",
    ]);
    const decodedList: unknown = ["operator@example.com"];
    expect(schema.parse(decodedList)).toEqual(["operator@example.com"]);
    expect(schema.safeParse("not json").success).toBe(false);
    expect(schema.safeParse('[""]').success).toBe(false);
  });

  test("json defaults fill omitted object fields", () => {
    expect(
      flagValueSchema("the-storm-promotion-settings").parse(
        '{"model":"gpt-6-luna","maxSteps":80,"timeoutMinutes":15,"monthlySolverUsd":10,"enabledTargets":[]}',
      ),
    ).toMatchObject({ dailySpendUsd: 5 });
  });
});

describe("flagValueKind and encodings", () => {
  test("number encodings read as number; string and json read as string", () => {
    for (const key of MANAGED_VARIANT_FLAG_KEYS) {
      expect(flagValueKind(key)).toBe(
        flagValueEncoding(key) === "number" ? "number" : "string",
      );
    }
    expect(flagValueKind("delivery-lease-seconds")).toBe("number");
    expect(flagValueKind("delivery-operator-logins")).toBe("string");
  });

  test("every key exports a draft 2020-12 JSON Schema", () => {
    const schemas = flagValueJsonSchemas();
    expect(Object.keys(schemas)).toEqual(
      [...MANAGED_VARIANT_FLAG_KEYS].toSorted((left, right) =>
        left < right ? -1 : 1,
      ),
    );
    for (const entry of Object.values(schemas)) {
      expect(entry.schema["$schema"]).toBe(
        "https://json-schema.org/draft/2020-12/schema",
      );
    }
    expect(schemas["delivery-lease-seconds"]).toEqual({
      encoding: "number",
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "integer",
        minimum: 60,
        maximum: 7200,
      },
    });
  });

  test("generated JSON Schema file matches the registry", async () => {
    const { generateFlagValueSchemasJson } =
      await import("../scripts/generate-flag-types.ts");
    const onDisk = await Bun.file(
      new URL("flag-value-schemas.generated.json", import.meta.url),
    ).text();
    expect(onDisk).toBe(await generateFlagValueSchemasJson());
  });
});

describe("model-id routes", () => {
  const TOOLS_LANGUAGE: ModelRoute = {
    kind: "native",
    endpoint: "language",
    requires: ["tools"],
  };
  const STRUCTURED_LANGUAGE: ModelRoute = {
    kind: "native",
    endpoint: "language",
    requires: ["structuredOutputs"],
  };
  const DECISIONS: ModelRoute = { kind: "native", endpoint: "decisions" };
  const expectedRoutes: Record<string, ModelRoute> = {
    "antispam-tier1-model": STRUCTURED_LANGUAGE,
    "antispam-tier2-model": STRUCTURED_LANGUAGE,
    "scout-explore-model": {
      kind: "native",
      endpoint: "language",
      requires: ["tools", "imageInput"],
    },
    "scout-report-ai-model": TOOLS_LANGUAGE,
    "storm-brain-model": STRUCTURED_LANGUAGE,
    "storm-brain-decisions-model": DECISIONS,
    "temporal-agent-chat-discord-claude-default-model": {
      kind: "claudeAgentSdk",
    },
    "temporal-agent-chat-imessage-claude-model": { kind: "claudeAgentSdk" },
    "temporal-agent-chat-discord-codex-default-model": { kind: "codexSdk" },
    "temporal-agent-chat-imessage-codex-model": { kind: "codexSdk" },
  };

  test("each model-id key carries its consumer's route in the generated JSON Schema", () => {
    const generated = z
      .record(
        z.string(),
        z.object({ schema: z.record(z.string(), z.unknown()) }),
      )
      .parse(generatedJsonSchemas);
    const tagged = Object.fromEntries(
      Object.entries(generated).flatMap(([key, entry]) =>
        MODEL_ROUTE_KEYWORD in entry.schema
          ? [[key, entry.schema[MODEL_ROUTE_KEYWORD]]]
          : [],
      ),
    );
    expect(tagged).toEqual(expectedRoutes);
    for (const key of Object.keys(expectedRoutes)) {
      expect(generated[key]?.schema).toMatchObject({
        type: "string",
        minLength: 1,
        maxLength: 200,
      });
    }
  });

  test("the route tag does not change what parses", () => {
    const tagged = modelIdFor({ kind: "codexSdk" });
    for (const value of ["gpt-6.1-sol", "not-in-any-catalog", "", "a b"]) {
      expect(tagged.safeParse(value).success).toBe(
        ModelIdSchema.safeParse(value).success,
      );
    }
    expect(validateVariantValue("storm-brain-model", "custom-model").ok).toBe(
      true,
    );
  });

  test("rejects a malformed route", () => {
    const malformed: unknown = { kind: "native", endpoint: "speech" };
    expect(ModelRouteSchema.safeParse(malformed).success).toBe(false);
  });
});

describe("merge-train-settings", () => {
  test("decodes and encodes canonical merge-train-settings payloads", () => {
    expect(
      decodeVariantValue(
        "merge-train-settings",
        '{"coalesceWindowSeconds":60,"maxBatchSize":6,"speculativeOverlap":true}',
      ),
    ).toEqual({
      coalesceWindowSeconds: 60,
      maxBatchSize: 6,
      maxPrsPerTrain: 15,
      speculativeOverlap: true,
      trainFirst: false,
      maxParallelTrains: 1,
    });
    expect(
      encodeVariantValue("merge-train-settings", {
        coalesceWindowSeconds: 0,
        maxBatchSize: 2,
        maxPrsPerTrain: 10,
        speculativeOverlap: false,
        trainFirst: true,
        maxParallelTrains: 2,
      }),
    ).toBe(
      '{"coalesceWindowSeconds":0,"maxBatchSize":2,"maxPrsPerTrain":10,"speculativeOverlap":false,"trainFirst":true,"maxParallelTrains":2}',
    );
    const decodedSettings: unknown = {
      coalesceWindowSeconds: 600,
      maxBatchSize: 30,
      maxPrsPerTrain: 30,
      speculativeOverlap: true,
      trainFirst: true,
    };
    expect(
      flagValueSchema("merge-train-settings").parse(decodedSettings),
    ).toEqual({
      coalesceWindowSeconds: 600,
      maxBatchSize: 30,
      maxPrsPerTrain: 30,
      speculativeOverlap: true,
      trainFirst: true,
      maxParallelTrains: 1,
    });
  });

  test.each([
    [
      '{"coalesceWindowSeconds":-1,"maxBatchSize":6,"speculativeOverlap":true}',
      "/coalesceWindowSeconds",
    ],
    [
      '{"coalesceWindowSeconds":601,"maxBatchSize":6,"speculativeOverlap":true}',
      "/coalesceWindowSeconds",
    ],
    [
      '{"coalesceWindowSeconds":60,"maxBatchSize":1,"speculativeOverlap":true}',
      "/maxBatchSize",
    ],
    [
      '{"coalesceWindowSeconds":60,"maxBatchSize":31,"speculativeOverlap":true}',
      "/maxBatchSize",
    ],
    [
      '{"coalesceWindowSeconds":60,"maxBatchSize":6,"maxPrsPerTrain":31,"speculativeOverlap":true}',
      "/maxPrsPerTrain",
    ],
    [
      '{"coalesceWindowSeconds":60,"maxBatchSize":6,"speculativeOverlap":true,"maxParallelTrains":3}',
      "/maxParallelTrains",
    ],
    [
      '{"coalesceWindowSeconds":60,"maxBatchSize":6,"speculativeOverlap":"yes"}',
      "/speculativeOverlap",
    ],
    [
      '{"coalesceWindowSeconds":60,"maxBatchSize":6,"speculativeOverlap":true,"extra":1}',
      "",
    ],
  ] as const)("rejects invalid merge-train-settings %s at %j", (raw, path) => {
    const result = validateVariantValue("merge-train-settings", raw);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.path)).toContain(path);
  });
});
