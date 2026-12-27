import {
  assertSafeCredentialPayload,
  assertVaultIsolation,
  FINANCES_AUTOMATION_VAULT,
  type FinanceProviderSpec,
  getFinanceProvider,
  listFinanceProviders,
  redactSecrets,
} from "#commands/finance/providers.ts";
import { spawnCapture } from "#lib/spawn-capture.ts";

export const FINANCE_EXIT_CODES = { ok: 0, error: 2 } as const;

type OpRunner = (
  args: readonly string[],
  options?: { readonly stdin?: string },
) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;
type FinanceAuthDeps = {
  readonly runOp?: OpRunner;
  readonly launchBrowserFlow?: (spec: FinanceProviderSpec) => Promise<void>;
  readonly acquireCredential?: (spec: FinanceProviderSpec) => Promise<string>;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
};

const FORBIDDEN_PROVIDER_PATTERN = /okta|work[-_]?sso|sso/iu;

async function defaultRunOp(
  args: readonly string[],
  options?: { readonly stdin?: string },
) {
  if (options?.stdin === undefined) return spawnCapture(["op", ...args]);
  const proc = Bun.spawn(["op", ...args], {
    stdin: new Blob([options.stdin]),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  return { exitCode: await proc.exited, stdout, stderr };
}

async function defaultLaunchBrowserFlow(
  spec: FinanceProviderSpec,
): Promise<void> {
  if (process.platform === "darwin") {
    await Bun.spawn(["open", spec.loginUrl], { windowsHide: true }).exited;
  }
}

async function defaultAcquireCredential(
  spec: FinanceProviderSpec,
): Promise<string> {
  if (process.stdin.isTTY) {
    throw new Error(
      `Interactive stdin capture requires piping ${spec.fieldLabel} over stdin (e.g. \`pbpaste | toolkit finance auth ${spec.id}\`) so secrets never appear in shell history or argv.`,
    );
  }
  return new Response(Bun.stdin.stream()).text();
}

const opField = (id: string, type: string, value: string) => ({
  id,
  label: id,
  type,
  value,
});

async function persistToFinancesVault(
  spec: FinanceProviderSpec,
  secretValue: string,
  runOp: OpRunner,
): Promise<"updated" | "created"> {
  assertVaultIsolation(spec);
  assertSafeCredentialPayload(secretValue);
  const v = ["--vault", FINANCES_AUTOMATION_VAULT];
  const probe = await runOp([
    "item",
    "get",
    spec.itemTitle,
    ...v,
    "--format",
    "json",
  ]);
  const template = JSON.stringify({
    title: spec.itemTitle,
    category: "API_CREDENTIAL",
    fields: [
      opField(spec.fieldLabel, "CONCEALED", secretValue),
      opField("provider", "STRING", spec.id),
      opField("credential_class", "STRING", spec.credentialClass),
    ],
  });
  const isUpdate = probe.exitCode === 0;
  const opArgs = isUpdate
    ? ["item", "edit", spec.itemTitle, ...v]
    : ["item", "create", ...v, "-"];
  const writeResult = await runOp(opArgs, { stdin: template });
  if (writeResult.exitCode !== 0) {
    throw new Error(
      `op item ${isUpdate ? "edit" : "create"} failed (exit ${String(writeResult.exitCode)}): ${redactSecrets(writeResult.stderr.trim(), [secretValue])}`,
    );
  }
  return isUpdate ? "updated" : "created";
}

function emitAuthResult(
  spec: FinanceProviderSpec,
  action: "dry-run" | "updated" | "created",
  json: boolean | undefined,
  out: (line: string) => void,
): void {
  const result = {
    provider: spec.id,
    displayName: spec.displayName,
    credentialClass: spec.credentialClass,
    vault: spec.vault,
    itemTitle: spec.itemTitle,
    fieldLabel: spec.fieldLabel,
    requiresLocalBrowser: spec.requiresLocalBrowser,
    action,
    secretRedacted: true as const,
    instructions: spec.instructions,
  };
  if (json === true) {
    out(JSON.stringify(result, null, 2));
    return;
  }
  for (const line of [
    `Provider:     ${result.displayName} (${result.provider})`,
    `Class:        ${result.credentialClass}`,
    `1P Vault:     ${result.vault}`,
    `1P Item:      ${result.itemTitle} [field: ${result.fieldLabel}]`,
    `Browser MFA:  ${result.requiresLocalBrowser ? "required (personal MacBook)" : "not required"}`,
    `Status:       ${result.action} (secret value redacted)`,
    "Instructions:",
    ...result.instructions.map((s) => `  - ${s}`),
  ]) {
    out(line);
  }
}

function resolveRequestedProvider(
  providerArg: string | undefined,
  err: (line: string) => void,
): FinanceProviderSpec | null {
  const supported = listFinanceProviders()
    .map((p) => p.id)
    .join(", ");
  if (providerArg === undefined || providerArg.trim().length === 0) {
    err(`Error: missing <provider>. Supported providers: ${supported}`);
    return null;
  }
  if (FORBIDDEN_PROVIDER_PATTERN.test(providerArg)) {
    err(
      `Error: provider '${providerArg}' is forbidden. Work Okta/SSO credentials must never be stored in ${FINANCES_AUTOMATION_VAULT}.`,
    );
    return null;
  }
  const spec = getFinanceProvider(providerArg);
  if (spec === undefined) {
    err(
      `Error: unknown provider '${providerArg}'. Supported providers: ${supported}`,
    );
    return null;
  }
  return spec;
}

export async function financeAuthCommand(
  providerArg: string | undefined,
  options: {
    readonly dryRun?: boolean | undefined;
    readonly json?: boolean | undefined;
  },
  deps: FinanceAuthDeps = {},
): Promise<number> {
  const out = deps.out ?? console.log;
  const err = deps.err ?? console.error;
  const spec = resolveRequestedProvider(providerArg, err);
  if (spec === null) return FINANCE_EXIT_CODES.error;

  let acquiredSecret: string | undefined;
  try {
    assertVaultIsolation(spec);
    if (options.dryRun === true) {
      emitAuthResult(spec, "dry-run", options.json, out);
      return FINANCE_EXIT_CODES.ok;
    }
    if (spec.requiresLocalBrowser) {
      await (deps.launchBrowserFlow ?? defaultLaunchBrowserFlow)(spec);
    }
    const rawSecret = await (
      deps.acquireCredential ?? defaultAcquireCredential
    )(spec);
    acquiredSecret = rawSecret.trim();
    const action = await persistToFinancesVault(
      spec,
      acquiredSecret,
      deps.runOp ?? defaultRunOp,
    );
    emitAuthResult(spec, action, options.json, out);
    return FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    const raw = error instanceof Error ? error.message : String(error);
    err(
      `Error: ${redactSecrets(raw, acquiredSecret === undefined ? [] : [acquiredSecret])}`,
    );
    return FINANCE_EXIT_CODES.error;
  }
}
