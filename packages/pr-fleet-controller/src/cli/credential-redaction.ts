/**
 * Provider credentials visible to this process, for run-bundle redaction.
 *
 * Its own module because `main.ts` is at its line ceiling, and because the set
 * of names is the thing that changes: the llm-gateway virtual key the controller
 * runs with, plus any provider key still in the operator's environment, and a
 * bundle that leaks any of them is as bad as one that leaked another.
 */
const REDACTED_CREDENTIAL_NAMES = [
  "LLM_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
];

export function configuredSecretValues(
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const values: string[] = [];
  for (const name of REDACTED_CREDENTIAL_NAMES) {
    const value = env[name];
    if (value !== undefined && value !== "") values.push(value);
  }
  return values;
}
