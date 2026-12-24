// Builds the deliberately minimal process environment consumed by Codex SDK.
// (1) write the `pokemonctl` shell wrapper into a runtime helper directory so
// PATH lookup finds it, and (2) build a deliberately minimal env so a
// prompt-injected goal can't exfiltrate unrelated process secrets.
// Extracted from goal-manager.ts to keep that file under the 500-line cap.

import path from "node:path";
import { buildCodexCredentialEnvironment } from "./codex/codex-auth.ts";

// Only these variables are forwarded to the Codex SDK runtime. The goal text
// is attacker-controlled and Codex can read its own environment, so the
// SDK runtime must never inherit unrelated process secrets (DISCORD_TOKEN,
// etc.) that a prompt-injected goal could exfiltrate via `pokemonctl progress`.
// PATH/POKEMONCTL_* are injected explicitly below.
const INHERITED_ENVIRONMENT_ALLOWLIST = [
  "PATH",
  "HOME",
  "CODEX_HOME",
  "CODEX_ACCESS_TOKEN",
];

/** Codex reaches its control server and in-cluster Services directly. */
const LLM_PROXY_BYPASS = "localhost,127.0.0.1,::1,.svc,.cluster.local";

/**
 * Translate the pod's `AGENT_LLM_PROXY_URL` and `AGENT_LLM_PROXY_CA_FILE` into
 * proxy variables for the Codex child alone, so an llm-proxy outage stops
 * goals but never the pod's Discord traffic. Absent means Codex goes direct;
 * half a route is a deployment mistake and throws.
 *
 * Both CA variables add to the public roots. `SSL_CERT_FILE` would replace
 * them and break tunneled hosts such as `auth.openai.com`, so it stays unset.
 */
async function llmProxyEnvironment(
  sourceEnv: Readonly<Record<string, string | undefined>>,
): Promise<Record<string, string>> {
  const url = sourceEnv["AGENT_LLM_PROXY_URL"] ?? "";
  const caFile = sourceEnv["AGENT_LLM_PROXY_CA_FILE"] ?? "";
  if (url === "" && caFile === "") return {};
  if (url === "" || caFile === "") {
    throw new Error(
      `The Codex LLM proxy route is partially configured; missing ${url === "" ? "AGENT_LLM_PROXY_URL" : "AGENT_LLM_PROXY_CA_FILE"}`,
    );
  }
  const certificate = await Bun.file(caFile).text();
  if (!certificate.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error(
      `AGENT_LLM_PROXY_CA_FILE at ${caFile} does not contain a PEM certificate`,
    );
  }
  return {
    HTTPS_PROXY: url,
    NO_PROXY: LLM_PROXY_BYPASS,
    CODEX_CA_CERTIFICATE: caFile,
    NODE_EXTRA_CA_CERTS: caFile,
  };
}

export async function prepareRuntimeTools(
  helperDirectory: string,
): Promise<string> {
  const helperPath = path.join(helperDirectory, "pokemonctl");
  await Bun.write(
    helperPath,
    ["#!/bin/sh", 'exec bun "$POKEMONCTL_SCRIPT" "$@"', ""].join("\n"),
    { createPath: true },
  );

  const chmod = Bun.spawn(["chmod", "0755", helperPath], {
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  });
  const exitCode = await chmod.exited;
  if (exitCode !== 0) {
    const stderr = await new Response(chmod.stderr).text();
    throw new Error(`Failed to prepare pokemonctl wrapper: ${stderr}`);
  }

  return helperDirectory;
}

export type BuildEnvironmentInput = {
  runtimeDirectory: string;
  helperDirectory: string;
  controlHost: string;
  controlPort: number;
  controlToken: string;
  goalId: string;
};

export async function buildEnvironment(
  input: BuildEnvironmentInput,
  sourceEnv: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<Record<string, string>> {
  const inherited: Record<string, string> = {};
  for (const key of INHERITED_ENVIRONMENT_ALLOWLIST) {
    const value = sourceEnv[key];
    if (value !== undefined && value.length > 0) {
      inherited[key] = value;
    }
  }

  const inheritedPath = sourceEnv["PATH"];
  const pathParts = [
    input.helperDirectory,
    path.join(input.runtimeDirectory, "node_modules", ".bin"),
    path.join(
      input.runtimeDirectory,
      "packages",
      "backend",
      "node_modules",
      ".bin",
    ),
  ].filter((entry) => entry.length > 0);
  if (inheritedPath !== undefined && inheritedPath.length > 0) {
    pathParts.push(inheritedPath);
  }

  const codexCredentialEnvironment = buildCodexCredentialEnvironment(inherited);

  return {
    ...inherited,
    ...codexCredentialEnvironment,
    ...(await llmProxyEnvironment(sourceEnv)),
    PATH: pathParts.join(":"),
    POKEMONCTL_URL: `http://${input.controlHost}:${String(input.controlPort)}`,
    POKEMONCTL_TOKEN: input.controlToken,
    POKEMONCTL_GOAL_ID: input.goalId,
    POKEMONCTL_SCRIPT: path.join(
      input.runtimeDirectory,
      "packages",
      "backend",
      "src",
      "goal",
      "control",
      "pokemonctl.ts",
    ),
  };
}
