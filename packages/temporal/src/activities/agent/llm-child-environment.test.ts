import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "vitest";
import {
  resetGatewayWorkloadKeysForTests,
  takeGatewayWorkloadKeys,
} from "@shepherdjerred/llm-runtime/gateway-workloads";
import {
  captureCommand,
  mergeCommandEnvironment,
} from "#activities/command-runner.ts";
import {
  agentTaskProviderSecretTokens,
  agentTaskSecretTokens,
  envForTrustedAgent,
} from "#activities/agent/agent-task-env.ts";
import { codexApiAuth } from "#lib/agent-runner/llm-gateway-route.ts";
import { llmChildEnvironment } from "./llm-child-environment.ts";

const DATA_DRAGON = "LLM_GATEWAY_API_KEY_TEMPORAL_SCOUT_DATA_DRAGON";
const QUEUE_WINDOWS = "LLM_GATEWAY_API_KEY_TEMPORAL_SCOUT_QUEUE_WINDOWS";
const LIST = "LLM_GATEWAY_WORKLOADS";
const PRINT_ENV = [
  "bun",
  "-e",
  "process.stdout.write(JSON.stringify(process.env))",
];

function workerEnvironment(): Record<string, string | undefined> {
  return {
    LLM_GATEWAY_URL: "http://llm-gateway:7480",
    LLM_GATEWAY_API_KEY: "shared-gateway-key",
    OPENAI_API_KEY_SCOUT_QUEUE_WINDOWS: "queue-openai-key",
    [LIST]: "temporal-scout-data-dragon,temporal-scout-queue-windows",
    [DATA_DRAGON]: "data-dragon-key",
    [QUEUE_WINDOWS]: "queue-windows-key",
  };
}

const CHANGED = Object.keys(workerEnvironment());
const original = new Map(CHANGED.map((name) => [name, Bun.env[name]]));

function setWorkerEnvironment(): void {
  for (const [name, value] of Object.entries(workerEnvironment())) {
    Bun.env[name] = value;
  }
}

afterEach(() => {
  resetGatewayWorkloadKeysForTests();
  for (const [name, value] of original) {
    if (value === undefined) Reflect.deleteProperty(Bun.env, name);
    else Bun.env[name] = value;
  }
});

describe("a worker that holds two workload keys", () => {
  test("gives the Data Dragon script only the Data Dragon key", async () => {
    setWorkerEnvironment();
    takeGatewayWorkloadKeys();
    const { stdout } = await captureCommand(PRINT_ENV, {
      cwd: tmpdir(),
      env: llmChildEnvironment("temporal-scout-data-dragon"),
    });
    expect(JSON.parse(stdout)).toMatchObject({
      LLM_GATEWAY_URL: "http://llm-gateway:7480",
      LLM_GATEWAY_API_KEY: "data-dragon-key",
    });
    expect(stdout).not.toMatch(
      /queue-windows-key|shared-gateway-key|queue-openai-key|LLM_GATEWAY_WORKLOADS/u,
    );
  });

  test("gives no workload key to any other command", async () => {
    setWorkerEnvironment();
    takeGatewayWorkloadKeys();
    const { stdout } = await captureCommand(PRINT_ENV, { cwd: tmpdir() });
    expect(stdout).not.toMatch(
      /data-dragon-key|queue-windows-key|LLM_GATEWAY_WORKLOADS/u,
    );
  });

  test("gives a Codex job its own key and hides every key from its tools", () => {
    const env = workerEnvironment();
    takeGatewayWorkloadKeys(env);
    expect(codexApiAuth("scout-queue-windows", env)).toMatchObject({
      apiKey: "queue-windows-key",
    });
    expect(codexApiAuth("deps-summary", env)).toMatchObject({
      apiKey: "shared-gateway-key",
    });
    expect(JSON.stringify(envForTrustedAgent({}, env))).not.toMatch(/-key"/u);
    // Even a worker that never took its keys must not hand them to an agent.
    expect(
      JSON.stringify(envForTrustedAgent({}, workerEnvironment())),
    ).not.toMatch(/-key"/u);
  });

  test("still redacts the keys it took out of the environment", () => {
    const env = workerEnvironment();
    takeGatewayWorkloadKeys(env);
    const keys = ["data-dragon-key", "queue-windows-key"];
    expect(agentTaskSecretTokens(undefined, env)).toEqual(
      expect.arrayContaining(keys),
    );
    expect(agentTaskProviderSecretTokens(env)).toEqual(
      expect.arrayContaining(keys),
    );
  });
});

test("a script keeps its environment until its workload has moved", () => {
  const env = { LLM_GATEWAY_API_KEY: "shared-gateway-key", OTHER: "kept" };
  expect(
    mergeCommandEnvironment(
      env,
      llmChildEnvironment("temporal-scout-data-dragon"),
    ),
  ).toEqual(env);
});
