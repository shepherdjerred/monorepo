import { afterEach, describe, expect, test } from "vitest";
import {
  gatewayChildEnv,
  gatewayWorkloadKey,
  resetGatewayWorkloadKeysForTests,
  takeGatewayWorkloadKeys,
  takenGatewayKeys,
} from "@shepherdjerred/llm-runtime/gateway-workloads";
import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";

const VOICE = "LLM_GATEWAY_API_KEY_STREAMBOT_VOICE";
const CURATORS = "LLM_GATEWAY_API_KEY_STREAMBOT_CURATORS";

function twoWorkloads(): Record<string, string | undefined> {
  return {
    PATH: "/bin",
    LLM_GATEWAY_URL: "http://llm-gateway:7480",
    LLM_GATEWAY_API_KEY: "shared-key",
    LLM_GATEWAY_CALLER: "streambot",
    LLM_GATEWAY_WORKLOADS: "streambot-voice, streambot-curators",
    [VOICE]: "voice-key",
    [CURATORS]: "curators-key",
    OPENAI_API_KEY: "direct-key",
  };
}

afterEach(resetGatewayWorkloadKeysForTests);

describe("takeGatewayWorkloadKeys", () => {
  test("removes every workload variable and keeps the rest", () => {
    const env = twoWorkloads();
    takeGatewayWorkloadKeys(env);
    expect(Object.keys(env)).toEqual([
      "PATH",
      "LLM_GATEWAY_URL",
      "LLM_GATEWAY_API_KEY",
      "LLM_GATEWAY_CALLER",
      "OPENAI_API_KEY",
    ]);
    expect(takenGatewayKeys()).toEqual(["voice-key", "curators-key"]);
  });

  test("does nothing when no workload has moved", () => {
    const env = { LLM_GATEWAY_API_KEY: "shared-key" };
    takeGatewayWorkloadKeys(env);
    expect(env).toEqual({ LLM_GATEWAY_API_KEY: "shared-key" });
    expect(takenGatewayKeys()).toEqual([]);
  });

  test.each([
    ["an unknown name", { LLM_GATEWAY_WORKLOADS: "streambot-vioce" }, "vioce"],
    [
      "a duplicate",
      { LLM_GATEWAY_WORKLOADS: "streambot-voice,streambot-voice" },
      '"streambot-voice" twice',
    ],
    ["an empty list", { LLM_GATEWAY_WORKLOADS: "" }, "empty entry"],
    [
      "an empty entry",
      { LLM_GATEWAY_WORKLOADS: "streambot-voice,,streambot-curators" },
      "empty entry",
    ],
    ["no list", { LLM_GATEWAY_WORKLOADS: undefined }, VOICE],
    [
      "a key that is not listed",
      { LLM_GATEWAY_WORKLOADS: "streambot-voice" },
      `${CURATORS} is set`,
    ],
    ["a listed name without a key", { [VOICE]: undefined }, VOICE],
    ["a listed name with a blank key", { [VOICE]: " " }, VOICE],
    [
      "a key for an undeclared name",
      { LLM_GATEWAY_API_KEY_NOPE: "k" },
      "LLM_GATEWAY_API_KEY_NOPE",
    ],
  ])("refuses %s and names it, never the key", (_case, change, message) => {
    const env = { ...twoWorkloads(), ...change };
    let thrown: unknown;
    try {
      takeGatewayWorkloadKeys(env);
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain(message);
    expect(String(thrown)).not.toMatch(/voice-key|curators-key|shared-key/u);
  });
});

describe("credentials per workload", () => {
  test("a listed workload gets its own key and nothing else", () => {
    const env = twoWorkloads();
    takeGatewayWorkloadKeys(env);
    expect(
      providerCredentialsFromEnv(env, { workload: "streambot-voice" }),
    ).toEqual({
      gateway: {
        url: "http://llm-gateway:7480",
        apiKey: "voice-key",
        caller: "streambot",
      },
    });
  });

  test("a workload that has not moved keeps today's credentials", () => {
    const env = twoWorkloads();
    const before = providerCredentialsFromEnv({
      LLM_GATEWAY_URL: env["LLM_GATEWAY_URL"],
      LLM_GATEWAY_API_KEY: env["LLM_GATEWAY_API_KEY"],
      LLM_GATEWAY_CALLER: env["LLM_GATEWAY_CALLER"],
      OPENAI_API_KEY: env["OPENAI_API_KEY"],
    });
    takeGatewayWorkloadKeys(env);
    expect(providerCredentialsFromEnv(env)).toEqual(before);
    expect(
      providerCredentialsFromEnv(env, { workload: "scout-prod-text" }),
    ).toEqual(before);
  });

  test("an unnamed call fails once the shared key is gone", () => {
    const env = twoWorkloads();
    env["LLM_GATEWAY_API_KEY"] = undefined;
    takeGatewayWorkloadKeys(env);
    expect(() => providerCredentialsFromEnv(env)).toThrow(
      "missing LLM_GATEWAY_API_KEY",
    );
  });

  test("refuses to run while the keys are still inheritable", () => {
    expect(() => providerCredentialsFromEnv(twoWorkloads())).toThrow(
      "take-workload-keys",
    );
    expect(() => gatewayWorkloadKey("streambot-voice", twoWorkloads())).toThrow(
      "LLM_GATEWAY_WORKLOADS is still in the environment",
    );
  });
});

describe("child processes", () => {
  const PRINT_ENV = [
    process.execPath,
    "-e",
    "console.log(JSON.stringify(process.env))",
  ];

  async function childEnvironment(
    env: Record<string, string | undefined>,
  ): Promise<string> {
    const child = Bun.spawn(PRINT_ENV, {
      env,
      stdout: "pipe",
      windowsHide: true,
    });
    return await new Response(child.stdout).text();
  }

  test("inherit no workload key", async () => {
    const env = twoWorkloads();
    takeGatewayWorkloadKeys(env);
    const seen = await childEnvironment(env);
    expect(seen).not.toMatch(/voice-key|curators-key|LLM_GATEWAY_WORKLOADS/u);
  });

  test("see only their own key when they run a workload", async () => {
    const env = twoWorkloads();
    takeGatewayWorkloadKeys(env);
    const seen = await childEnvironment({
      ...env,
      ...gatewayChildEnv("streambot-voice"),
    });
    expect(JSON.parse(seen)).toMatchObject({
      LLM_GATEWAY_API_KEY: "voice-key",
    });
    expect(seen).not.toMatch(/curators-key|shared-key/u);
    expect(gatewayChildEnv("scout-prod-text")).toEqual({});
  });
});

async function startProcess(env: Record<string, string | undefined>) {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import "@shepherdjerred/llm-runtime/take-workload-keys";
         console.log("started");
         const child = Bun.spawn([process.execPath, "-e", "console.log(JSON.stringify(process.env))"], { env: Bun.env });
         console.log(await new Response(child.stdout).text());`,
    ],
    {
      cwd: import.meta.dirname,
      env,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

describe("a process that imports take-workload-keys first", () => {
  test("passes no workload key on", async () => {
    const { stdout, exitCode } = await startProcess(twoWorkloads());
    expect(exitCode).toBe(0);
    expect(stdout).toContain("shared-key");
    expect(stdout).not.toMatch(/voice-key|curators-key|LLM_GATEWAY_WORKLOADS/u);
  });

  test("stops before it does anything when the list is wrong", async () => {
    const { stdout, stderr, exitCode } = await startProcess({
      ...twoWorkloads(),
      LLM_GATEWAY_WORKLOADS: "streambot-voice,streambot-vioce",
    });
    expect(exitCode).not.toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toContain('lists "streambot-vioce"');
    expect(stderr).not.toMatch(/voice-key|curators-key|shared-key/u);
  });
});
