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

// These lines pin the federation audience and reconcile OpenAI key scopes.
const PROVIDER_ADMIN_ENDPOINT_LINES: Readonly<Record<string, string>> = {
  "packages/homelab-cdktn/src/stacks/anthropic-federation.ts":
    'audience: "https://api.anthropic.com",',
  "packages/homelab/scripts/tofu/openai-key-scopes.ts":
    "const url = `https://api.openai.com/v1/organization/projects/${key.project_id}/api_keys/${key.api_key_id}`;",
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
  return PROVIDER_ADMIN_ENDPOINT_LINES[filePath] === source.trim();
}
