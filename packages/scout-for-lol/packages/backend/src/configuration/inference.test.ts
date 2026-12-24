import { afterEach, expect, test } from "vitest";
import {
  resetGatewayWorkloadKeysForTests,
  takeGatewayWorkloadKeys,
} from "@shepherdjerred/llm-runtime/gateway-workloads";
import { scoutCredentials } from "#src/configuration/inference.ts";

const VARIABLES = ["LLM_GATEWAY_URL", "LLM_GATEWAY_API_KEY"] as const;
const original = new Map(VARIABLES.map((name) => [name, Bun.env[name]]));

afterEach(() => {
  resetGatewayWorkloadKeysForTests();
  for (const [name, value] of original) {
    if (value === undefined) Reflect.deleteProperty(Bun.env, name);
    else Bun.env[name] = value;
  }
});

function keyFor(
  ...input: Parameters<typeof scoutCredentials>
): string | undefined {
  return scoutCredentials(...input).gateway?.apiKey;
}

test("each stage and use reads its own key once it has one", () => {
  Bun.env["LLM_GATEWAY_URL"] = "http://llm-gateway.test:7480";
  Bun.env["LLM_GATEWAY_API_KEY"] = "shared-key";
  takeGatewayWorkloadKeys({
    LLM_GATEWAY_WORKLOADS: "scout-beta-text",
    LLM_GATEWAY_API_KEY_SCOUT_BETA_TEXT: "beta-text-key",
  });
  expect(keyFor("beta", "text")).toBe("beta-text-key");
  expect(keyFor("beta", "voice")).toBe("shared-key");
  expect(keyFor("prod", "text")).toBe("shared-key");
  expect(keyFor("dev", "text")).toBe("shared-key");
});
