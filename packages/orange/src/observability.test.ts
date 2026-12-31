import { initServerErrorReporting } from "@shepherdjerred/errors-config/server";
import { expect, test } from "vitest";
import { loadBootstrap } from "./config.ts";
import { initializeObservability } from "./observability.ts";

test("observability resolves the same Errors DSN as startup", () => {
  const env = {
    ERRORS_DSN: "http://new@errors.invalid/1",
  };
  const config = loadBootstrap({ ENVIRONMENT: "test", ...env });
  initServerErrorReporting(env);

  // The reporter throws when a second initialization names another DSN.
  initializeObservability(config);
  expect(() => {
    initializeObservability({
      ...config,
      ERRORS_DSN: "http://other@errors.invalid/2",
    });
  }).toThrow("different DSN");
});
