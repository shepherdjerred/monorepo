import {
  claudeIdentityExports as canonicalClaudeExports,
  codexIdentityExports as canonicalCodexExports,
  runIdentityHook,
  type IdentityHookOptions,
} from "#lib/agent/identity-hook.ts";

export function claudeIdentityExports(input: unknown): string {
  return canonicalClaudeExports(input);
}

export function codexIdentityExports(input: unknown): string {
  return canonicalCodexExports(input);
}

export async function identityHook(
  harness: string,
  input: unknown,
  environment: Readonly<Record<string, string | undefined>>,
  options?: IdentityHookOptions,
) {
  return runIdentityHook(
    harness,
    input,
    environment,
    options ?? { writeState: false },
  );
}
