import { describe, expect, test } from "vitest";
import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import {
  GATEWAY_KEY_VARIABLE_PREFIX,
  GATEWAY_WORKLOADS,
  GATEWAY_WORKLOADS_VARIABLE,
  gatewayKeyVariable,
  gatewayKeyVariables,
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

describe("gatewayKeyVariables", () => {
  const VOICE = gatewayKeyVariable("streambot-voice");
  const CURATORS = gatewayKeyVariable("streambot-curators");

  test("gives the variable of each listed workload", () => {
    expect([
      ...gatewayKeyVariables("streambot-voice, streambot-curators", [
        GATEWAY_WORKLOADS_VARIABLE,
        VOICE,
        CURATORS,
      ]),
    ]).toEqual([
      ["streambot-voice", VOICE],
      ["streambot-curators", CURATORS],
    ]);
  });

  test("is empty when no workload has moved", () => {
    expect(gatewayKeyVariables(undefined, []).size).toBe(0);
  });

  test.each([
    ["an unknown name", "streambot-vioce", [], 'lists "streambot-vioce"'],
    ["a duplicate", "streambot-voice,streambot-voice", [], "twice"],
    ["an empty entry", "streambot-voice,", [], "empty entry"],
    ["a variable that is not listed", "streambot-voice", [CURATORS], CURATORS],
    ["a variable without a list", undefined, [VOICE], VOICE],
  ])("refuses %s", (_case, list, present, message) => {
    expect(() => gatewayKeyVariables(list, present)).toThrow(message);
  });
});
