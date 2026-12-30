import { describe, expect, test } from "vitest";
import { flagDeploymentForSelector, flagDeployments } from "./deployments.ts";

describe("flag deployments", () => {
  test("ids and catalog/stage selectors are unique", () => {
    const ids = flagDeployments.map((deployment) => deployment.id);
    const selectors = flagDeployments.map(
      (deployment) => `${deployment.catalog}/${deployment.stage}`,
    );
    expect(flagDeployments).toHaveLength(31);
    expect(flagDeploymentForSelector("support", "prod")?.id).toBe(
      "support/prod",
    );
    expect(ids).toEqual([...ids].toSorted());
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(selectors).size).toBe(selectors.length);
    expect(flagDeploymentForSelector("golink", "prod")?.id).toBe("golink/prod");
    expect(flagDeploymentForSelector("mail", "prod")?.id).toBe("mail/prod");
    expect(flagDeploymentForSelector("feeds", "prod")?.id).toBe("feeds/prod");
    expect(flagDeploymentForSelector("errors", "prod")?.id).toBe("errors/prod");
    expect(flagDeploymentForSelector("artifacts", "prod")?.id).toBe(
      "artifacts/prod",
    );
    expect(flagDeploymentForSelector("orange", "prod")?.id).toBe("orange/prod");
  });

  test("Scout, Karma, and Storm have a second stage", () => {
    const beta = flagDeployments
      .filter((deployment) => deployment.stage === "beta")
      .map((deployment) => deployment.catalog)
      .toSorted();
    expect(beta).toEqual(["scout", "starlight-karma-bot", "storm"]);
    expect(flagDeploymentForSelector("storm", "beta")?.id).toBe("storm/beta");
    expect(flagDeploymentForSelector("storm", "prod")?.id).toBe("storm/prod");
  });

  test("the Temporal gateway's beta read is not a deployment", () => {
    expect(flagDeploymentForSelector("temporal", "beta")).toBeUndefined();
    expect(flagDeploymentForSelector("temporal", "prod")?.id).toBe(
      "temporal/prod",
    );
  });

  test("a prod-only catalog has no beta document", () => {
    expect(flagDeploymentForSelector("streambot", "beta")).toBeUndefined();
    expect(flagDeploymentForSelector("streambot", "prod")?.id).toBe(
      "streambot/prod",
    );
    expect(flagDeploymentForSelector("the-storm", "prod")?.id).toBe(
      "minecraft/tsmc",
    );
  });
});
