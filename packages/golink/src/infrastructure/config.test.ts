import { resolveErrorsDsn } from "@shepherdjerred/errors-config/server";
import { describe, expect, test } from "vitest";
import { BootstrapSchema } from "./config.ts";

const databaseUrl = "postgresql://golink-postgresql:5432/golink_db";

describe("BootstrapSchema Errors DSN", () => {
  test("parses ERRORS_DSN so telemetry resolves the DSN startup resolved", () => {
    const env = {
      ERRORS_DSN: "http://new@errors.invalid/1",
    };
    const { ERRORS_DSN } = BootstrapSchema.parse({
      DATABASE_URL: databaseUrl,
      ...env,
    });
    expect(resolveErrorsDsn({ ERRORS_DSN })).toBe(resolveErrorsDsn(env));
  });

  test("treats an empty ERRORS_DSN as unset", () => {
    const parsed = BootstrapSchema.parse({
      DATABASE_URL: databaseUrl,
      ERRORS_DSN: "",
    });
    expect(parsed.ERRORS_DSN).toBeUndefined();
  });
});

describe("BootstrapSchema feature-flag mode", () => {
  test.each(["flags", "static", "disabled"] as const)("accepts %s", (mode) => {
    const parsed = BootstrapSchema.parse({
      DATABASE_URL: databaseUrl,
      FEATURE_FLAGS_MODE: mode,
    });
    expect(parsed.FEATURE_FLAGS_MODE).toBe(mode);
  });

  test("treats an empty mode as unset", () => {
    const parsed = BootstrapSchema.parse({
      DATABASE_URL: databaseUrl,
      FEATURE_FLAGS_MODE: "",
    });
    expect(parsed.FEATURE_FLAGS_MODE).toBeUndefined();
  });

  test.each(["legacy", "maybe"] as const)(
    "rejects %s outside the shared flag client contract",
    (mode) => {
      expect(() =>
        BootstrapSchema.parse({
          DATABASE_URL: databaseUrl,
          FEATURE_FLAGS_MODE: mode,
        }),
      ).toThrow(/FEATURE_FLAGS_MODE/);
    },
  );
});
