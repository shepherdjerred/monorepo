import { describe, expect, it } from "vitest";
import { createBehaviorConfig, loadBootstrap } from "./config.ts";

describe("mailbox config", () => {
  it("loads defaults for bootstrap configuration", () => {
    const cfg = loadBootstrap({});
    expect(cfg.HOST).toBe("0.0.0.0");
    expect(cfg.PORT).toBe(7496);
    expect(cfg.ENVIRONMENT).toBe("production");
    expect(cfg.FLAGS_DEPLOYMENT).toBe("mailbox/prod");
    expect(cfg.DATABASE_URL).toBeUndefined();
  });

  it("defaults syncEnabled to false and telemetryEnabled to true when flags are off", async () => {
    const behavior = createBehaviorConfig(false);
    await expect(behavior.syncEnabled()).resolves.toBe(false);
    await expect(behavior.telemetryEnabled()).resolves.toBe(true);
  });
});
