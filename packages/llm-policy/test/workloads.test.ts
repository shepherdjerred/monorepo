import { describe, expect, test } from "vitest";
import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import {
  GATEWAY_KEY_VARIABLE_PREFIX,
  GATEWAY_WORKLOADS,
  GATEWAY_WORKLOADS_VARIABLE,
  gatewayKeyVariable,
  findGatewayWorkload,
} from "@shepherdjerred/llm-policy/workloads";

describe("gateway workload names", () => {
  test("list exactly the declared keys", () => {
    expect([...GATEWAY_WORKLOADS]).toEqual(
      VIRTUAL_KEYS_DESIRED_STATE.keys.map((key) => key.name),
    );
  });

  test("map to one key variable each", () => {
    const variables = GATEWAY_WORKLOADS.map((name) => gatewayKeyVariable(name));
    expect(new Set(variables).size).toBe(GATEWAY_WORKLOADS.length);
    expect(variables).not.toContain(GATEWAY_WORKLOADS_VARIABLE);
    expect(
      variables.every((name) => /^LLM_GATEWAY_API_KEY_[A-Z0-9_]+$/u.test(name)),
    ).toBe(true);
  });

  test("spell the variable in upper case with underscores", () => {
    expect(gatewayKeyVariable("temporal-scout-data-dragon")).toBe(
      `${GATEWAY_KEY_VARIABLE_PREFIX}TEMPORAL_SCOUT_DATA_DRAGON`,
    );
  });

  test("recognise only declared names", () => {
    expect(findGatewayWorkload("streambot-voice")).toBe("streambot-voice");
    expect(findGatewayWorkload("streambot-vioce")).toBeUndefined();
  });
});
