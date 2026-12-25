import { initServerErrorReporting } from "@shepherdjerred/bugsink-config/server";
import { expect, test } from "vitest";
import { BootstrapSchema } from "./config.ts";
import { initializeTelemetry } from "./telemetry.ts";

test("telemetry resolves the same Errors DSN as startup, from either name", () => {
  const env = {
    ERRORS_DSN: "http://new@errors.invalid/1",
    BUGSINK_DSN: "http://old@errors.invalid/2",
  };
  const config = BootstrapSchema.parse({
    DATABASE_URL: "postgresql://golink-postgresql:5432/golink_db",
    ...env,
  });
  initServerErrorReporting(env);

  // The reporter throws when a second initialization names another DSN.
  initializeTelemetry(config, false);
  expect(() => {
    initializeTelemetry({ ...config, ERRORS_DSN: undefined }, false);
  }).toThrow("different DSN");
});
