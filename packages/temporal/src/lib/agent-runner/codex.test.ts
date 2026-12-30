import { mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod/v4";

const mocks = vi.hoisted(() => ({
  constructor: vi.fn(),
  resumeThread: vi.fn(),
  startThread: vi.fn(),
  createCodexConfig: vi.fn(),
  prepareProviderWorkspace: vi.fn(),
  restoreProviderWorkspace: vi.fn(),
  finishParser: vi.fn(),
}));

vi.mock("@openai/codex-sdk", () => ({
  Codex: class {
    constructor(options: unknown) {
      mocks.constructor(options);
    }

    startThread(options: unknown): unknown {
      return mocks.startThread(options);
    }

    resumeThread(id: string, options: unknown): unknown {
      return mocks.resumeThread(id, options);
    }
  },
}));
vi.mock("@shepherdjerred/llm-runtime", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createCodexConfig: mocks.createCodexConfig,
}));
vi.mock("./provider-workspace.ts", () => ({
  prepareProviderWorkspace: mocks.prepareProviderWorkspace,
  restoreProviderWorkspace: mocks.restoreProviderWorkspace,
}));
vi.mock("@shepherdjerred/llm-observability/codex-jsonl", () => ({
  createCodexJsonlParser: () => ({
    push: vi.fn(),
    finish: mocks.finishParser,
  }),
}));
vi.mock("@shepherdjerred/llm-observability/wrappers/codex", () => ({
  attachCodexTrace: () => ({
    run: (operation: () => unknown) => operation(),
    end: vi.fn(),
  }),
}));

import { runCodexAgentTurn } from "./codex.ts";

function streamedEvents(): AsyncIterable<unknown> {
  return (async function* () {
    yield { type: "thread.started", thread_id: "codex-session" };
    yield { type: "turn.started" };
    yield {
      type: "item.completed",
      item: {
        id: "message",
        type: "agent_message",
        text: "done codex-secret",
      },
    };
    yield {
      type: "turn.completed",
      usage: {
        input_tokens: 13,
        cached_input_tokens: 5,
        cache_write_input_tokens: 3,
        output_tokens: 8,
        reasoning_output_tokens: 2,
      },
    };
  })();
}

beforeEach(() => {
  vi.unstubAllEnvs();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.createCodexConfig.mockReturnValue({
    codexOptions: {},
    routeModelId: "gpt-5.4",
  });
  mocks.startThread.mockReturnValue({
    runStreamed: () => Promise.resolve({ events: streamedEvents() }),
  });
  mocks.resumeThread.mockReturnValue({
    runStreamed: () => Promise.resolve({ events: streamedEvents() }),
  });
});
afterEach(() => vi.unstubAllEnvs());

async function withLifecycleDirectory(
  name: string,
  action: (input: { directory: string; codexHome: string }) => Promise<void>,
): Promise<void> {
  const directory = path.join(os.tmpdir(), `${name}-${crypto.randomUUID()}`);
  const codexHome = path.join(directory, "home");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await action({ directory, codexHome });
    const restored = await stat(directory);
    expect(restored.mode & 0o777).toBe(0o700);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function runApiTurn(
  beforeEvent = () => Promise.resolve(true),
  redactTokens: string[] = ["codex-secret"],
) {
  const codexHome = path.join(
    os.tmpdir(),
    `codex-runner-test-${crypto.randomUUID()}`,
  );
  try {
    return await runCodexAgentTurn({
      service: "temporal",
      callSite: "storm-promotion",
      prompt: "continue",
      model: "gpt-5.4",
      maxTurns: 4,
      turnBudgetKind: "turns",
      cwd: "/work/session",
      auth: {
        kind: "llm-gateway",
        url: "http://llm-gateway.test",
        apiKey: "gw_fixture",
        workload: "renovate-proposal",
      },
      env: { CODEX_HOME: codexHome },
      signal: new AbortController().signal,
      sandboxPolicy: {
        sandboxMode: "workspace-write",
        networkAccessEnabled: true,
        webSearchMode: "live",
      },
      redactTokens,
      beforeEvent,
      onEvent: vi.fn(),
    });
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
}

describe("runCodexAgentTurn failure classification", () => {
  test("workspace restoration failures retain generation classification", async () => {
    mocks.restoreProviderWorkspace.mockRejectedValue(
      new Error("restore failed"),
    );
    await expect(runApiTurn()).rejects.toMatchObject({
      name: "AgentTurnExecutionError",
      generationStarted: true,
      message: expect.stringContaining("restore failed"),
    });
  });

  test.each([
    { type: "turn.failed", error: { message: "failed with codex-secret" } },
    { type: "error", message: "failed with codex-secret" },
  ])("redacts terminal provider failures before propagation", async (event) => {
    mocks.startThread.mockReturnValue({
      runStreamed: () =>
        Promise.resolve({
          events: (async function* () {
            yield event;
          })(),
        }),
    });

    const failure = runApiTurn();
    await expect(failure).rejects.toMatchObject({
      name: "AgentTurnExecutionError",
      generationStarted: true,
      message: expect.stringContaining("failed with ***"),
    });
    await expect(failure).rejects.not.toThrow("codex-secret");
  });

  test("cleanup failures retain billed generation classification", async () => {
    mocks.finishParser.mockImplementation(() => {
      throw new Error("cleanup failed");
    });
    await expect(runApiTurn()).rejects.toMatchObject({
      name: "AgentTurnExecutionError",
      generationStarted: true,
      possiblyAppliedEffects: false,
      message: expect.stringContaining("cleanup failed"),
    });
  });

  test("refresh failures classify the raw effectful event before tracing", async () => {
    mocks.startThread.mockReturnValue({
      runStreamed: () =>
        Promise.resolve({
          events: (async function* () {
            yield {
              type: "item.started",
              item: {
                id: "command",
                type: "command_execution",
                command: "touch result",
                aggregated_output: "",
                exit_code: null,
                status: "in_progress",
              },
            };
          })(),
        }),
    });
    await expect(
      runApiTurn(() => Promise.resolve(false)),
    ).rejects.toMatchObject({
      name: "AgentTurnExecutionError",
      generationStarted: true,
      possiblyAppliedEffects: true,
    });
  });

  test("redacts credentials added during a stream refresh", async () => {
    const redactTokens = ["codex-secret"];
    mocks.startThread.mockReturnValue({
      runStreamed: () =>
        Promise.resolve({
          events: (async function* () {
            yield {
              type: "item.completed",
              item: {
                id: "message",
                type: "agent_message",
                text: "done rotated-secret",
              },
            };
          })(),
        }),
    });

    const outcome = await runApiTurn(() => {
      redactTokens.push("rotated-secret");
      return Promise.resolve(true);
    }, redactTokens);

    expect(outcome.finalText).toBe("done ***");
  });
});

describe("runCodexAgentTurn preparation", () => {
  test("sends API-billed runs through the LLM gateway as the agent runner", async () => {
    let configInput: unknown;
    mocks.createCodexConfig.mockImplementation((input: unknown) => {
      configInput = input;
      throw new Error("stop after configuration");
    });

    await expect(
      runCodexAgentTurn({
        service: "temporal",
        callSite: "renovate-bundle",
        prompt: "bundle",
        model: "gpt-6-luna",
        maxTurns: 4,
        turnBudgetKind: "tool-steps",
        cwd: "/work/session",
        auth: {
          kind: "llm-gateway",
          url: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
          apiKey: "gw_fixture_virtualkey",
          workload: "renovate-proposal",
        },
        // The worker's own gateway key must not ride along in the child env.
        env: { PATH: "/usr/bin", LLM_GATEWAY_API_KEY: "worker-gateway-key" },
        signal: new AbortController().signal,
        sandboxPolicy: {
          sandboxMode: "workspace-write",
          networkAccessEnabled: true,
          webSearchMode: "live",
        },
        beforeEvent: () => Promise.resolve(true),
        onEvent: vi.fn(),
      }),
    ).rejects.toThrow("stop after configuration");

    expect(configInput).toEqual({
      gateway: {
        url: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
        apiKey: "gw_fixture_virtualkey",
        caller: "temporal-agent-runner",
      },
      attribution: { host: os.hostname(), workload: "renovate-proposal" },
      modelId: "gpt-6-luna",
      env: { PATH: "/usr/bin" },
    });
  });

  test("keeps the native scoped permission profile from being overridden by legacy thread flags", async () => {
    mocks.createCodexConfig.mockReturnValue({
      codexOptions: { configOverrides: ['model_provider="fixture"'] },
      routeModelId: "gpt-5.4",
    });
    await withLifecycleDirectory(
      "codex-scoped-profile",
      async ({ codexHome }) => {
        await runCodexAgentTurn({
          service: "temporal",
          callSite: "storm-promotion",
          prompt: "inspect",
          model: "gpt-5.4",
          maxTurns: 4,
          turnBudgetKind: "turns",
          cwd: "/work/session",
          auth: {
            kind: "llm-gateway",
            url: "http://llm-gateway.test",
            apiKey: "gw_fixture",
            workload: "agent-task",
          },
          env: { CODEX_HOME: codexHome },
          signal: new AbortController().signal,
          sandboxPolicy: {
            sandboxMode: "workspace-write",
            networkAccessEnabled: true,
            webSearchMode: "disabled",
          },
          scopedPermissions: {
            denyReadPaths: ["/private/MailMate"],
            unixSockets: ["/private/task.sock"],
          },
          beforeEvent: () => Promise.resolve(true),
          onEvent: vi.fn(),
        });
      },
    );
    expect(mocks.constructor).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          default_permissions: "agent-task",
          features: { plugins: false },
        }),
        configOverrides: expect.arrayContaining([
          'model_provider="fixture"',
          'permissions.agent-task.filesystem={"/private/MailMate"="deny"}',
        ]),
      }),
    );
    const thread = z
      .record(z.string(), z.unknown())
      .parse(mocks.startThread.mock.calls[0]?.[0]);
    expect(thread).not.toHaveProperty("sandboxMode");
    expect(thread).not.toHaveProperty("networkAccessEnabled");
    expect(thread).toHaveProperty("webSearchMode", "disabled");
  });

  test("uses a persistent API-key home for an initial session", async () => {
    vi.stubEnv("AGENT_PROVIDER_UID", "1001");
    let expectedCodexHome = "";
    mocks.createCodexConfig.mockImplementation((input: unknown) => {
      const parsed = z
        .object({ env: z.record(z.string(), z.string()) })
        .parse(input);
      expect(parsed.env["HOME"]).toBe(expectedCodexHome);
      expect(parsed.env["CODEX_HOME"]).toBe(expectedCodexHome);
      throw new Error("Codex setup failed");
    });

    await withLifecycleDirectory(
      "codex-api-key-lifecycle",
      async ({ codexHome }) => {
        expectedCodexHome = codexHome;
        await expect(
          runCodexAgentTurn({
            service: "temporal",
            callSite: "storm-promotion",
            prompt: "continue",
            model: "gpt-5.6-luna",
            maxTurns: 4,
            turnBudgetKind: "turns",
            cwd: "/work/session",
            auth: {
              kind: "llm-gateway",
              url: "http://llm-gateway.test",
              apiKey: "gw_fixture",
              workload: "agent-task",
            },
            env: { CODEX_HOME: codexHome },
            signal: new AbortController().signal,
            sandboxPolicy: {
              sandboxMode: "danger-full-access",
              networkAccessEnabled: true,
              webSearchMode: "live",
            },
            beforeEvent: () => Promise.resolve(true),
            onEvent: vi.fn(),
          }),
        ).rejects.toMatchObject({ name: "AgentTurnExecutionError" });
      },
    );
  });
});

describe("runCodexAgentTurn", () => {
  test("automatically wraps the bundled Codex launcher with the provider uid", async () => {
    let wrapperPath = "";
    let wrapperScript = "";
    let providerHome = "";
    mocks.createCodexConfig.mockImplementation((input: unknown) => {
      const parsed = z
        .object({ env: z.record(z.string(), z.string()) })
        .parse(input);
      providerHome = z.string().parse(parsed.env["HOME"]);
      expect(providerHome).not.toBe("/root");
      expect(parsed.env["CODEX_HOME"]).toBe(path.join(providerHome, ".codex"));
      return {
        codexOptions: { env: parsed.env },
        routeModelId: "gpt-5.6-luna",
      };
    });
    mocks.constructor.mockImplementation((options: unknown) => {
      const parsed = z
        .object({ codexPathOverride: z.string().min(1) })
        .parse(options);
      wrapperPath = parsed.codexPathOverride;
    });
    mocks.startThread.mockReturnValue({
      runStreamed: async () => {
        wrapperScript = await Bun.file(wrapperPath).text();
        return { events: streamedEvents() };
      },
    });
    vi.stubEnv("AGENT_PROVIDER_UID", "1001");

    await runCodexAgentTurn({
      service: "temporal",
      callSite: "storm-promotion",
      prompt: "start",
      model: "gpt-5.6-luna",
      maxTurns: 4,
      turnBudgetKind: "turns",
      cwd: "/work/session",
      auth: {
        kind: "llm-gateway",
        url: "http://llm-gateway.test",
        apiKey: "gw_fixture",
        workload: "agent-task",
      },
      env: { PATH: "/bin", HOME: "/root" },
      signal: new AbortController().signal,
      sandboxPolicy: {
        sandboxMode: "danger-full-access",
        networkAccessEnabled: true,
        webSearchMode: "live",
      },
      skipGitRepoCheck: true,
      redactTokens: ["openai-secret"],
      beforeEvent: () => Promise.resolve(true),
      onEvent: vi.fn(),
    });

    expect(wrapperScript).toContain(
      "'setpriv' '--reuid=1001' '--regid=1001' '--clear-groups' '--'",
    );
    expect(wrapperScript).toContain(shellQuoteForTest(process.execPath));
    expect(wrapperScript).toContain("codex.js");
    expect(await Bun.file(wrapperPath).exists()).toBe(false);
    expect(mocks.prepareProviderWorkspace).toHaveBeenCalledWith(
      "/work/session",
      1001,
    );
    expect(mocks.prepareProviderWorkspace).toHaveBeenCalledWith(
      providerHome,
      1001,
    );
    expect(
      await Bun.file(path.join(providerHome, ".codex", "auth.json")).exists(),
    ).toBe(false);
    expect(await Bun.file(providerHome).exists()).toBe(false);
  });
});

function shellQuoteForTest(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

describe("runCodexAgentTurn SDK cancellation", () => {
  test("a caller abort after a failed turn never reaches the SDK child signal", async () => {
    let sdkSignal: AbortSignal | undefined;
    mocks.createCodexConfig.mockReturnValue({
      codexOptions: {},
      routeModelId: "gpt-5.4",
    });
    mocks.startThread.mockReturnValue({
      runStreamed: (_prompt: string, options: { signal: AbortSignal }) => {
        sdkSignal = options.signal;
        return Promise.resolve({
          events: (async function* () {
            yield {
              type: "turn.failed",
              error: {
                message: "Your API project has reached its spend limit.",
              },
            };
          })(),
        });
      },
    });
    const caller = new AbortController();
    await withLifecycleDirectory("codex-sdk-abort", async ({ codexHome }) => {
      await expect(
        runCodexAgentTurn({
          service: "temporal",
          callSite: "storm-promotion",
          prompt: "reply",
          model: "gpt-5.4",
          maxTurns: 4,
          turnBudgetKind: "tool-steps",
          cwd: "/work/session",
          auth: {
            kind: "llm-gateway",
            url: "http://llm-gateway.test",
            apiKey: "gw_fixture",
            workload: "agent-task",
          },
          env: { CODEX_HOME: codexHome },
          signal: caller.signal,
          sandboxPolicy: {
            sandboxMode: "workspace-write",
            networkAccessEnabled: true,
            webSearchMode: "disabled",
          },
          beforeEvent: () => Promise.resolve(true),
          onEvent: vi.fn(),
        }),
      ).rejects.toThrow("spend limit");
    });
    // Promotion activities abort their completion signal in `finally`.
    caller.abort();
    expect(sdkSignal?.aborted).toBe(false);
  });
});
