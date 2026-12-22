// Deployment manifests and bootstrap surfaces that hand each workload its own
// per-app, per-environment provider credential. Anthropic is federated in
// production, so these hold OpenAI and Gemini keys only.
export const PROVIDER_CREDENTIAL_WIRING_PATHS = new Set([
  "ci/scripts/images/smoke-app-in-image.ts",
  // The Storm brain has one manually provisioned OpenAI key in its dedicated
  // 1Password item; this is deployment wiring, not application inference.
  "packages/homelab/src/cdk8s/src/resources/storm-brain/index.ts",
  // Wires the per-workload Gemini key and Anthropic federation identifiers
  // that the operator-applied OpenTofu stacks write to 1Password.
  "packages/homelab/src/cdk8s/src/misc/llm-provider-credentials.ts",
  "packages/homelab/src/cdk8s/src/resources/temporal/workers/operations-workers.ts",
  "packages/homelab/src/cdk8s/src/resources/temporal/workers/worker.ts",
  "packages/scout-for-lol/dev-web.env.tpl",
  // Justin hands its project key to the Codex SDK inside the agent container.
  "packages/justin-principal-engineer/src/container-entry.ts",
  "packages/justin-principal-engineer/src/host/docker.ts",
  // Operator CLIs document the key they read through providerCredentialsFromEnv.
  "packages/monarch/scripts/match-emails.ts",
  "packages/temporal/scripts/glitter/run-glitter-context-refresh-local.ts",
  // Centralized 1Password credential broker (`toolkit run --env OPENAI_API_KEY`),
  // not an inference callsite.
  "packages/toolkit/src/lib/credential-registry.ts",
]);

// Deployment binds scoped names to the old Secret field through key handoff.
// Local jobs may read the operator key. Inference still uses llm-runtime.
const TEMPORAL_OPENAI_CREDENTIAL_LINES: Readonly<Record<string, string>> = {
  "packages/homelab/src/cdk8s/src/resources/temporal/workers/openai-workload-env.ts":
    ': "OPENAI_API_KEY",',
  "packages/temporal/src/shared/agent/openai-workload-credentials.ts":
    'const local = env["OPENAI_API_KEY"]?.trim();',
  "packages/temporal/src/activities/agent/synthesis-runtime.ts":
    "OPENAI_API_KEY: openAiWorkloadKey(workload),",
};

// These lines pin the federation audience, exchange the admin federation JWT,
// probe Anthropic spend-limit capability read-only, and reconcile OpenAI key scopes.
const PROVIDER_ADMIN_ENDPOINT_LINES: Readonly<
  Record<string, readonly string[]>
> = {
  "packages/homelab-cdktn/src/stacks/anthropic-federation.ts": [
    'audience: "https://api.anthropic.com",',
  ],
  "packages/homelab/src/delivery-platform-grants.ts": [
    'export const ANTHROPIC_FEDERATION_AUDIENCE = "https://api.anthropic.com";',
  ],
  "packages/homelab/scripts/tofu/anthropic-federation-auth.ts": [
    'const TOKEN_ENDPOINT = "https://api.anthropic.com/v1/oauth/token";',
  ],
  "packages/homelab/scripts/tofu/anthropic-spend-limit-api.ts": [
    '"https://api.anthropic.com/v1/organizations/workspaces";',
    '"https://api.anthropic.com/v1/organizations/spend_limits";',
  ],
  "packages/homelab/scripts/tofu/openai-key-scopes.ts": [
    "const url = `https://api.openai.com/v1/organization/projects/${key.project_id}/api_keys/${key.api_key_id}`;",
  ],
};

export function isProviderCredentialWiringLine(
  filePath: string,
  source: string,
): boolean {
  return TEMPORAL_OPENAI_CREDENTIAL_LINES[filePath] === source.trim();
}

export function isProviderAdminEndpointLine(
  filePath: string,
  source: string,
): boolean {
  return (
    PROVIDER_ADMIN_ENDPOINT_LINES[filePath]?.includes(source.trim()) ?? false
  );
}
