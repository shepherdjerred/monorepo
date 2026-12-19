import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApplicationFailure } from "@temporalio/activity";
import { register } from "#observability/metrics.ts";
import type {
  AgentTaskInput,
  AgentTaskProvider,
} from "#shared/agent/agent-task.ts";
import { agentTaskCollectorReceiptId } from "#shared/agent/agent-task-evidence-contract.ts";
import type { ReportEvidenceReceiptV1 } from "#shared/reports/report.ts";
import { redactSecrets } from "#shared/redact.ts";
import { createAgentTaskActivities } from "./agent-task.ts";
import type {
  AgentTaskSdkResult,
  AgentTaskSdkRunInput,
} from "./agent-task-sdk.ts";
import { AgentTurnExecutionError } from "#lib/agent-runner/errors.ts";
import { ProviderBudgetExceeded } from "#lib/agent-runner/provider-budget.ts";
import { readAiProviderBudgetDeferredCount } from "#observability/metrics-ai-budget.ts";
import {
  agentTaskSecretTokens,
  envForEvidenceCollector,
  envForProvider,
  envForTrustedAgent,
  readAgentTaskMountedSecretTokens,
} from "./agent-task-env.ts";

type SdkRunner = (input: AgentTaskSdkRunInput) => Promise<AgentTaskSdkResult>;

function sdkResult(
  provider: AgentTaskProvider,
  output: unknown,
  evidenceEvents: unknown[] = [],
): AgentTaskSdkResult {
  return {
    output,
    finalText: typeof output === "string" ? output : JSON.stringify(output),
    evidenceEvents,
    provider,
    model: "test-model",
    durationMs: 25,
    sessionId: "test-session",
    usage: {
      inputTokens: 10,
      cachedInputTokens: 2,
      cacheWriteInputTokens: 0,
      outputTokens: 5,
      reasoningTokens: 1,
    },
    costUsd: provider === "claude" ? 0.01 : undefined,
    eventCount: 2,
    firstEventLatencyMs: 5,
    maxIdleMs: 10,
    generationStarted: true,
    possiblyAppliedEffects: false,
  };
}

function createTestAgentTaskActivities(
  sdkRunner: SdkRunner,
  evidenceCollector: (
    input: AgentTaskInput,
    workdir: string,
  ) => Promise<ReportEvidenceReceiptV1[]> = () => Promise.resolve([]),
) {
  return createAgentTaskActivities(sdkRunner, evidenceCollector);
}

async function testWorkdir(): Promise<string> {
  return await mkdtemp(path.join(os.tmpdir(), "agent-task-test-"));
}

async function captureRunFailure(
  activities: ReturnType<typeof createTestAgentTaskActivities>,
): Promise<unknown> {
  try {
    await activities.runAgentTask({
      input: baseInput,
      workdir: await testWorkdir(),
    });
  } catch (error: unknown) {
    return error;
  }
  throw new Error("expected agent task to fail");
}

// runAgent builds a real provider environment, which fails fast without the
// provider's own credential.
const originalOpenAiCredential = Bun.env["OPENAI_API_KEY"];

beforeAll(() => {
  Bun.env["OPENAI_API_KEY"] = "test-openai-credential";
});

afterAll(() => {
  if (originalOpenAiCredential === undefined) {
    delete Bun.env["OPENAI_API_KEY"];
  } else {
    Bun.env["OPENAI_API_KEY"] = originalOpenAiCredential;
  }
});

const baseInput: AgentTaskInput = {
  title: "Metric placement test",
  prompt: "Return a short report.",
  provider: "codex",
  mode: "report-only",
  allowSelfCancel: false,
  repo: { fullName: "shepherdjerred/monorepo", ref: "main" },
};

const v2Input: AgentTaskInput = {
  contractVersion: 2,
  title: "Two-phase evidence test",
  prompt: "Check the current service state.",
  checks: [
    {
      id: "service-health",
      label: "Service health",
      required: true,
      evidenceRequirement: "A successful command response.",
      evidenceCollectors: [
        {
          id: "service-health-command",
          kind: "command",
          argv: ["service-health", "--json"],
          output: "json",
          expectation: { kind: "exit-code", passedExitCodes: [0] },
        },
      ],
    },
  ],
  provider: "codex",
  mode: "report-only",
  allowSelfCancel: false,
  repo: { fullName: "shepherdjerred/monorepo", ref: "main" },
};

describe("agentTaskActivities", () => {
  it("records a successful run after agent output parses", async () => {
    const activities = createTestAgentTaskActivities((input) =>
      Promise.resolve(
        sdkResult(input.config.provider, {
          markdown: "task complete",
          followUp: null,
          cancelCron: null,
          cancelReason: null,
        }),
      ),
    );

    const result = await activities.runAgentTask({
      input: baseInput,
      workdir: await testWorkdir(),
    });

    if (result.contractVersion !== 1) {
      throw new TypeError("expected legacy contract result");
    }
    expect(result.payload.markdown).toBe("task complete");
    const exposition = await register.metrics();
    expect(exposition).toMatch(
      /agent_task_runs_total\{[^}]*provider="codex"[^}]*outcome="success"/,
    );
  });

  it("finalizes v2 output against receipts captured during investigation", async () => {
    const phases: string[] = [];
    const allowedToolsByPhase = new Map<string, readonly string[]>();
    const collectorReceiptId = agentTaskCollectorReceiptId(
      "service-health",
      "service-health-command",
    );
    const commandEvent = {
      type: "item.completed",
      item: {
        id: "command-1",
        type: "command_execution",
        command: "service-health --json",
        aggregated_output: '{"healthy":true}',
        exit_code: 0,
        status: "completed",
      },
    };
    const activities = createTestAgentTaskActivities(
      (input) => {
        const phase = input.config.phase;
        phases.push(phase);
        allowedToolsByPhase.set(phase, input.config.allowedTools);
        const finalizing = phase === "finalization";
        if (finalizing) {
          expect(input.config.prompt).toContain("Captured evidence catalog:");
          expect(input.config.prompt).toContain(collectorReceiptId);
          expect(input.config.prompt).toContain(
            "Preliminary service assessment.",
          );
        }
        return Promise.resolve(
          sdkResult(
            "codex",
            {
              headline: finalizing
                ? "The service is healthy."
                : "Preliminary service assessment.",
              checks: [
                {
                  id: "service-health",
                  status: "passed",
                  summary: "The command succeeded.",
                  evidenceReceiptIds: finalizing ? [collectorReceiptId] : [],
                },
              ],
              findings: [],
              limitations: [],
              actions: [],
              synthesis: null,
              followUp: null,
              retirementRecommendation: null,
            },
            finalizing ? [] : [commandEvent],
          ),
        );
      },
      () =>
        Promise.resolve([
          {
            id: collectorReceiptId,
            source: "declared-command:service-health-command",
            origin: "declared-collector",
            observedAt: "2026-08-10T12:00:00.000Z",
            status: "success",
            semanticStatus: "passed",
            command: '["service-health","--json"]',
            exitCode: 0,
            excerpt: '{"healthy":true}',
          },
        ]),
    );
    const workdir = await testWorkdir();

    const investigation = await activities.investigateAgentTask({
      input: v2Input,
      workdir,
    });
    const result = await activities.finalizeAgentTask({
      input: v2Input,
      workdir,
      investigation,
    });

    expect(phases).toEqual(["investigation", "finalization"]);
    // Finalization may only reason over the captured catalog, so it gets no tools.
    expect(allowedToolsByPhase.get("finalization")).toEqual([]);
    expect(allowedToolsByPhase.get("investigation")?.length).toBeGreaterThan(0);
    expect(result.payload.checks[0]?.evidenceReceiptIds).toEqual([
      collectorReceiptId,
    ]);
    expect(result.evidence[0]).toMatchObject({
      id: "command-1",
      origin: "provider",
      status: "success",
      command: "service-health --json",
    });
    expect(result.evidence[1]).toMatchObject({
      id: collectorReceiptId,
      origin: "declared-collector",
      status: "success",
    });
  });
});

describe("agent task runtime support", () => {
  it("makes a completed SDK failure non-retryable", async () => {
    const activities = createTestAgentTaskActivities(() => {
      throw new AgentTurnExecutionError("hit max turns", {
        provider: "codex",
        generationStarted: true,
        possiblyAppliedEffects: false,
        authOrQuotaFailure: false,
      });
    });

    const caught = await captureRunFailure(activities);
    expect(caught).toBeInstanceOf(ApplicationFailure);
    expect(caught instanceof ApplicationFailure && caught.nonRetryable).toBe(
      true,
    );
    expect(caught instanceof Error ? caught.message : "").toContain(
      "hit max turns",
    );
  });

  it("records provider budget deferral metric before throwing ProviderBudgetDeferred", async () => {
    const before = await readAiProviderBudgetDeferredCount(
      "agent-task",
      "project_spend_limit_exceeded",
    );

    const activities = createTestAgentTaskActivities(() => {
      throw new AgentTurnExecutionError("budget exceeded", {
        provider: "codex",
        cause: new ProviderBudgetExceeded("project_spend_limit_exceeded"),
        generationStarted: false,
        possiblyAppliedEffects: false,
        authOrQuotaFailure: true,
      });
    });

    const caught = await captureRunFailure(activities);
    expect(caught).toBeInstanceOf(ApplicationFailure);
    expect(caught instanceof ApplicationFailure ? caught.type : undefined).toBe(
      "ProviderBudgetDeferred",
    );
    const after = await readAiProviderBudgetDeferredCount(
      "agent-task",
      "project_spend_limit_exceeded",
    );
    expect(after).toBe(before + 1);
  });

  it("never retries an agent whose structured output violates the contract", async () => {
    const activities = createTestAgentTaskActivities(() =>
      Promise.resolve(sdkResult("codex", { markdown: "" })),
    );

    const caught = await captureRunFailure(activities);
    expect(caught).toBeInstanceOf(ApplicationFailure);
    expect(caught instanceof ApplicationFailure && caught.nonRetryable).toBe(
      true,
    );
    expect(caught instanceof ApplicationFailure ? caught.type : undefined).toBe(
      "AgentSdkOutputContractFailure",
    );
    const exposition = await register.metrics();
    expect(exposition).toMatch(
      /agent_task_output_contract_failures_total\{[^}]*reason="invalid-structured-output"/,
    );
  });

  it("reports a missing structured output as a contract failure, never as prose", async () => {
    const activities = createTestAgentTaskActivities(() =>
      Promise.resolve(sdkResult("codex", undefined)),
    );

    const caught = await captureRunFailure(activities);
    expect(caught instanceof Error ? caught.message : "").toContain(
      "missing-structured-output",
    );
    const exposition = await register.metrics();
    expect(exposition).toMatch(
      /agent_task_output_contract_failures_total\{[^}]*reason="missing-structured-output"/,
    );
  });

  it("redacts native SDK provider keys and operational credentials", () => {
    const openAiApiKey = "openai-distinct-secret";
    const tokens = agentTaskSecretTokens("github-token", {
      OPENAI_API_KEY: openAiApiKey,
      HA_TOKEN: "ha-distinct-secret",
      AWS_SECRET_ACCESS_KEY: "aws-distinct-secret",
      AGENT_TASK_API_TOKEN: "agent-task-distinct-secret",
      GITHUB_WEBHOOK_SECRET: "github-webhook-secret",
      XCODE_CLOUD_WEBHOOK_TOKEN: "xcode-distinct-secret",
      DATABASE_URL: "postgres://user:database-secret@example",
      BUGSINK_DSN:
        "https://bugsink-public@bugsink.example/42?token=bugsink-query-secret",
    });

    expect(tokens).toContain(openAiApiKey);
    expect(tokens).toContain("ha-distinct-secret");
    expect(tokens).toContain("aws-distinct-secret");
    expect(tokens).toContain("agent-task-distinct-secret");
    expect(tokens).toContain("github-webhook-secret");
    expect(tokens).toContain("xcode-distinct-secret");
    expect(tokens).toContain("postgres://user:database-secret@example");
    expect(tokens).toContain("database-secret");
    expect(tokens).toContain("bugsink-public");
    expect(tokens).toContain("bugsink-query-secret");
  });

  it("includes mounted service-account credentials in diagnostic redaction", async () => {
    const tokenPath = path.join(
      os.tmpdir(),
      `agent-task-service-account-${crypto.randomUUID()}`,
    );
    await Bun.write(tokenPath, "mounted-service-account-token\n");

    try {
      const mountedTokens = await readAgentTaskMountedSecretTokens([tokenPath]);
      const tokens = agentTaskSecretTokens("github-token", {}, mountedTokens);

      expect(tokens).toContain("mounted-service-account-token");
      expect(
        redactSecrets("final prose: mounted-service-account-token", tokens),
      ).toBe("final prose: ***");
    } finally {
      await rm(tokenPath);
    }
  });
});

describe("agent task environment boundary", () => {
  it("gives declared collectors no provider or delivery credentials", () => {
    expect(
      envForEvidenceCollector("/tmp/collector-home", {
        PATH: "/usr/bin",
        PROMETHEUS_URL: "http://prometheus.local",
        CLAUDE_CODE_OAUTH_TOKEN: "claude-secret",
        OPENAI_API_KEY: "codex-secret",
        MAIL_API_TOKEN: "mail-secret",
        MAIL_API_URL: "http://mail.mail.svc:7371",
        AGENT_TASK_API_TOKEN: "api-secret",
      }),
    ).toEqual({
      PATH: "/usr/bin",
      PROMETHEUS_URL: "http://prometheus.local",
      HOME: "/tmp/collector-home",
    });
  });

  it("retains legacy Claude decoding but refuses fresh execution", () => {
    expect(() =>
      envForProvider("claude", "/tmp/agent-home", {
        CLAUDE_CODE_OAUTH_TOKEN: "legacy-token",
      }),
    ).toThrow(
      "Legacy Claude agent tasks can be decoded for replay but cannot execute",
    );
  });

  it("allows only non-secret read-only runtime configuration", () => {
    const environment = envForProvider("codex", "/tmp/agent-home", {
      PATH: "/usr/bin",
      HOME: "/home/worker",
      OPENAI_API_KEY: "codex-credential",
      LLM_GATEWAY_API_KEY: "gateway-credential",
      ALERT_DASHBOARD_URL: "http://alerts.local",
      MAIL_API_TOKEN: "mail-secret",
      MAIL_API_URL: "http://mail.mail.svc:7371",
      SENDER_EMAIL: "sender@example.test",
      GITHUB_WEBHOOK_SECRET: "webhook-secret",
      BUGSINK_TOKEN: "bugsink-secret",
      GRAFANA_API_KEY: "grafana-secret",
      CLAUDE_CODE_OAUTH_TOKEN: "other-provider-credential",
      GH_TOKEN: "personal-token",
      GITHUB_APP_PRIVATE_KEY: "private-key",
    });

    // The inference credential travels as the run's explicit `auth`.
    expect(environment).toEqual({
      PATH: "/usr/bin",
      HOME: "/tmp/agent-home",
      ALERT_DASHBOARD_URL: "http://alerts.local",
    });
    expect(environment).not.toHaveProperty("OPENAI_API_KEY");
    expect(environment).not.toHaveProperty("LLM_GATEWAY_API_KEY");
    expect(environment).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(environment).not.toHaveProperty("GH_TOKEN");
    expect(environment).not.toHaveProperty("GITHUB_APP_PRIVATE_KEY");
    expect(environment).not.toHaveProperty("MAIL_API_TOKEN");
    expect(environment).not.toHaveProperty("MAIL_API_URL");
    expect(environment).not.toHaveProperty("SENDER_EMAIL");
    expect(environment).not.toHaveProperty("GITHUB_WEBHOOK_SECRET");
    expect(environment).not.toHaveProperty("BUGSINK_TOKEN");
    expect(environment).not.toHaveProperty("GRAFANA_API_KEY");
  });

  it("gives a trusted agent its operational credentials but only its own provider credential", () => {
    const environment = envForTrustedAgent(
      { OPENAI_API_KEY: "openai-agent-key", GH_TOKEN: "minted" },
      {
        PATH: "/usr/bin",
        // The audit genuinely needs these to inspect live state.
        GRAFANA_API_KEY: "grafana-secret",
        ARGOCD_AUTH_TOKEN: "argocd-secret",
        BUGSINK_TOKEN: "bugsink-secret",
        TALOSCONFIG: "/etc/talos/config",
        // The worker's own copy of this agent's provider key is replaced by the
        // override; an unrelated provider credential must not be inherited. A
        // trusted agent has Bash, so inheriting it would make it exfiltratable
        // by a mistaken or injected command.
        OPENAI_API_KEY: "worker-openai-key",
        ANTHROPIC_API_KEY: "anthropic-key",
        LLM_GATEWAY_API_KEY: "worker-gateway-key",
        // Replaced by the minted installation token.
        GH_TOKEN: "worker-token",
        GITHUB_APP_PRIVATE_KEY: "private-key",
        // Delivery stays in the parent.
        MAIL_API_TOKEN: "mail-secret",
        MAIL_API_URL: "http://mail.mail.svc:7371",
        MAIL_FROM: "reports@sjer.red",
        RECIPIENT_EMAIL: "recipient@example.test",
      },
    );

    expect(environment).toEqual({
      PATH: "/usr/bin",
      GRAFANA_API_KEY: "grafana-secret",
      ARGOCD_AUTH_TOKEN: "argocd-secret",
      BUGSINK_TOKEN: "bugsink-secret",
      TALOSCONFIG: "/etc/talos/config",
      OPENAI_API_KEY: "openai-agent-key",
      GH_TOKEN: "minted",
    });
    expect(environment).toHaveProperty("OPENAI_API_KEY", "openai-agent-key");
    expect(environment).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(environment).not.toHaveProperty("LLM_GATEWAY_API_KEY");
    expect(environment).not.toHaveProperty("GITHUB_APP_PRIVATE_KEY");
    expect(environment).not.toHaveProperty("MAIL_API_TOKEN");
    expect(environment).not.toHaveProperty("MAIL_API_URL");
    expect(environment).not.toHaveProperty("MAIL_FROM");
    expect(environment).not.toHaveProperty("RECIPIENT_EMAIL");
  });
});
