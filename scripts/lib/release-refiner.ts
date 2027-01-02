import { Codex, type CodexOptions } from "@openai/codex-sdk";
import {
  createCodexConfig,
  type GatewayCredentials,
} from "@shepherdjerred/llm-runtime";
import { z } from "zod";

import { retryOnceAfterOutputLimit } from "./release/output-limit-retry.ts";
import {
  inspectDraft,
  hasReadyReleasePr,
  listOpenReleasePrs,
  ReleaseRefinerResultSchema,
  verifyReleaseRefinerResult,
  type ReleaseRefinerResult,
} from "./release/refiner-verification.ts";
import { runAllowExit, type RunOptions, type RunResult } from "./run.ts";

const CODEX_MODEL = "gpt-5.6-luna";
// Every inference credential the release lane's environment may carry. The
// refiner strips all of them before independently verifying the agent result.
const AGENT_CREDENTIAL_ENVIRONMENT = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CODEX_ACCESS_TOKEN",
  "CODEX_ACCOUNT_ID",
  "CODEX_API_KEY",
  "CODEX_ID_TOKEN",
  "CODEX_REFRESH_TOKEN",
  "LLM_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
];
const OUTPUT_TAIL_LIMIT = 16_384;

// Structured Outputs requires an object at the root, so keep the status union
// under result. The same Zod contract validates the final SDK response.
const ReleaseRefinerOutputSchema = z
  .object({ result: z.union(ReleaseRefinerResultSchema.options) })
  .strict();
export type RefinerProvider = "codex" | "none" | "deferred";

export type RefinerCommandRunner = (
  command: string[],
  options: RunOptions,
) => Promise<RunResult>;

export type RunReleaseRefinerInput = {
  root: string;
  openCheckout: (expectedHead: string) => Promise<{
    path: string;
    cleanup: () => Promise<void>;
  }>;
  prompt: string;
  env: Record<string, string>;
  /** The `ci-release-refiner` llm-gateway virtual key and its attribution. */
  gateway: GatewayCredentials;
  execute?: RefinerCommandRunner;
  runCodex?: ReleaseAgentRunner;
};

export type ReleaseAgentOutcome = { kind: "completed"; output: string };

export type ReleaseAgentRunner = (
  input: RunReleaseRefinerInput,
) => Promise<ReleaseAgentOutcome>;

function parseReleaseRefinerResult(
  output: string,
): ReleaseRefinerResult | null {
  try {
    const raw: unknown = JSON.parse(output);
    const parsed = ReleaseRefinerOutputSchema.safeParse(raw);
    return parsed.success ? parsed.data.result : null;
  } catch {
    return null;
  }
}

function outputTail(value: string): string {
  const trimmed = value.trim();
  return trimmed.length <= OUTPUT_TAIL_LIMIT
    ? trimmed
    : trimmed.slice(-OUTPUT_TAIL_LIMIT);
}

function requireSuccessfulResult(
  provider: string,
  output: string,
): ReleaseRefinerResult {
  const result = parseReleaseRefinerResult(output);
  if (result === null) {
    throw new Error(
      `${provider} release refiner exited 0 without a valid success envelope` +
        (output.trim() === ""
          ? ""
          : `\n--- stdout (tail) ---\n${outputTail(output)}`),
    );
  }
  return result;
}

function commandFailure(provider: string, result: RunResult): Error {
  const stdout = outputTail(result.stdout);
  const stderr = outputTail(result.stderr);
  const details = [
    stdout === "" ? null : `--- stdout (tail) ---\n${stdout}`,
    stderr === "" ? null : `--- stderr (tail) ---\n${stderr}`,
  ].filter((detail) => detail !== null);
  return new Error(
    `${provider} release refiner failed (exit ${result.exitCode.toString()})` +
      (details.length === 0 ? "" : `\n${details.join("\n")}`),
  );
}

/**
 * Non-secret process and TLS settings the refiner agents inherit from the CI
 * image. This is an allowlist, not a denylist, for the same reason
 * `envForProvider` is one in packages/temporal: this agent runs with Bash and
 * network access, so anything reachable from their environment is exfiltratable
 * by a prompt-injected or merely mistaken command. The main-only release lane
 * runs with `GITHUB_APP_PRIVATE_KEY` set — `setupGitAuth()` requires it — so a
 * denylist of inference credentials would hand the agent a long-lived GitHub
 * App key it has no use for, along with every other CI secret nobody thought to
 * enumerate. The agent needs `PATH`, TLS/proxy settings, the minted `GH_TOKEN`
 * askpass environment, and its own provider credential; nothing else.
 */
const AGENT_PROCESS_ENVIRONMENT_KEYS = new Set([
  // Codex is launched from the CI image's mise-aware PATH.
  "PATH",
  "HOME",
  "SHELL",
  "TERM",
  "TMPDIR",
  "TZ",
  "LANG",
  "LC_ALL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
]);

/**
 * Build a native SDK environment for the release refiner.
 *
 * The SDK replaces the child environment wholesale rather than layering onto
 * `process.env` the way `run()` does, so passing only the git-auth env would
 * drop the CI image's mise `PATH`. Copy only the allowlisted process/TLS
 * settings, then add the git auth this run needs. The gateway virtual key is
 * passed through the Codex SDK constructor and never inherited by tool
 * subprocesses.
 */
export function refinerSdkEnv(
  input: Pick<RunReleaseRefinerInput, "env">,
  credentials: Readonly<Record<string, string>>,
  sourceEnv: Readonly<Record<string, string | undefined>> = Bun.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== "string") continue;
    if (!AGENT_PROCESS_ENVIRONMENT_KEYS.has(key)) continue;
    env[key] = value;
  }
  return { ...env, ...input.env, ...credentials };
}

const GATEWAY_CODEX_PROVIDER = "llm-gateway";

/**
 * Codex configuration that sends every model request through llm-gateway.
 *
 * Codex will not let configuration override its built-in `openai` provider, and
 * that provider has no static headers, so the gateway is declared as its own
 * Responses provider. It reads `CODEX_API_KEY`, which the SDK sets from
 * `apiKey` in the Codex process; the shell policy keeps that and every other
 * inference credential out of the agent's tool subprocesses.
 */
export function gatewayCodexConfig(
  gateway: GatewayCredentials,
): NonNullable<CodexOptions["config"]> {
  const url = gateway.url.trim().replace(/\/+$/u, "");
  const caller = gateway.caller?.trim();
  const host = gateway.host?.trim();
  return {
    model_provider: GATEWAY_CODEX_PROVIDER,
    model_providers: {
      [GATEWAY_CODEX_PROVIDER]: {
        name: GATEWAY_CODEX_PROVIDER,
        base_url: `${url}/openai/v1`,
        wire_api: "responses",
        env_key: "CODEX_API_KEY",
        http_headers: {
          ...(caller === undefined || caller === ""
            ? {}
            : { "X-LLM-Caller": caller }),
          ...(host === undefined || host === "" ? {} : { "X-LLM-Host": host }),
        },
      },
    },
    shell_environment_policy: { exclude: AGENT_CREDENTIAL_ENVIRONMENT },
  };
}

async function runCodexSdk(
  input: RunReleaseRefinerInput,
): Promise<ReleaseAgentOutcome> {
  const codexConfig = createCodexConfig({
    gateway: input.gateway,
    modelId: CODEX_MODEL,
    env: refinerSdkEnv(input, {}),
  });
  const codex = new Codex({
    ...codexConfig.codexOptions,
    config: {
      ...gatewayCodexConfig(input.gateway),
      project_doc_max_bytes: 0,
      features: { apps: false, plugins: false, multi_agent: false },
    },
  });
  const thread = codex.startThread({
    approvalPolicy: "never",
    model: codexConfig.routeModelId,
    modelReasoningEffort: "medium",
    networkAccessEnabled: true,
    sandboxMode: "danger-full-access",
    skipGitRepoCheck: true,
    webSearchMode: "disabled",
    workingDirectory: input.root,
  });
  const result = await thread.run(input.prompt, {
    outputSchema: z.toJSONSchema(ReleaseRefinerOutputSchema),
  });
  console.log(
    `Codex release refiner completed (model=${codexConfig.catalogModelId}, ${String(result.usage?.input_tokens ?? 0)} input tokens, ${String(result.usage?.output_tokens ?? 0)} output tokens).`,
  );
  return { kind: "completed", output: result.finalResponse };
}

async function verifiedCommand(
  input: RunReleaseRefinerInput,
  execute: RefinerCommandRunner,
  command: string[],
): Promise<string> {
  const result = await execute(command, {
    cwd: input.root,
    capture: true,
    echoCapturedStdout: false,
    env: input.env,
    unsetEnv: AGENT_CREDENTIAL_ENVIRONMENT,
  });
  if (result.exitCode !== 0) {
    throw commandFailure("Release refiner verification", result);
  }
  return result.stdout;
}

export async function runReleaseRefiner(
  input: RunReleaseRefinerInput,
): Promise<RefinerProvider> {
  const execute = input.execute ?? runAllowExit;
  const read = async (command: string[]): Promise<string> =>
    verifiedCommand(input, execute, command);
  // A previous attempt may have published before hitting the output limit.
  // Re-read GitHub before each attempt and never reuse a dirty working tree.
  const attempt = async (): Promise<ReleaseRefinerResult | RefinerProvider> => {
    const [pr] = await listOpenReleasePrs(read);
    if (pr === undefined) return "none";
    if (!pr.isDraft) return "deferred";
    const draft = await inspectDraft(read, pr);
    if (draft === "deferred") return "deferred";
    if (draft === "verified") {
      console.log(
        `Release PR #${String(pr.number)} already refined at ${pr.headRefOid}`,
      );
      return "none";
    }
    const checkout = await input.openCheckout(pr.headRefOid);
    try {
      const codex = await (input.runCodex ?? runCodexSdk)({
        ...input,
        env: { ...input.env, RELEASE_REFINER_CHECKOUT: checkout.path },
      });
      return requireSuccessfulResult("Codex", codex.output);
    } finally {
      await checkout.cleanup();
    }
  };

  let result = await retryOnceAfterOutputLimit(attempt);
  if (typeof result === "string") return result;
  // The model sometimes reports that a human marked the PR ready when nobody
  // did. A second false report fails verification below.
  if (result.status === "deferred" && !(await hasReadyReleasePr(read))) {
    console.warn(
      "The refiner deferred, but the release PR is still a draft; starting over once.",
    );
    result = await retryOnceAfterOutputLimit(attempt);
    if (typeof result === "string") return result;
  }
  await verifyReleaseRefinerResult(read, result);
  return result.status === "deferred" ? "deferred" : "codex";
}
