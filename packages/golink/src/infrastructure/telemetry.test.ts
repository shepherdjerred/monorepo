import { initServerErrorReporting } from "@shepherdjerred/errors-config/server";
import { expect, test } from "vitest";
import { BootstrapSchema } from "./config.ts";
import { initializeTelemetry } from "./telemetry.ts";

test("telemetry resolves the same Errors DSN as startup", () => {
  const env = {
    ERRORS_DSN: "http://new@errors.invalid/1",
  };
  const config = BootstrapSchema.parse({
    DATABASE_URL: "postgresql://golink-postgresql:5432/golink_db",
    ...env,
  });
  initServerErrorReporting(env);

  // The reporter throws when a second initialization names another DSN.
  initializeTelemetry(config, false);
  expect(() => {
    initializeTelemetry(
      { ...config, ERRORS_DSN: "http://other@errors.invalid/2" },
      false,
    );
  }).toThrow("different DSN");
});
