import {
  assertSafeCredentialPayload,
  assertVaultIsolation,
  FINANCES_AUTOMATION_VAULT,
  type FinanceProviderId,
  type FinanceProviderSpec,
  getFinanceProvider,
  listFinanceProviders,
  redactSecrets,
} from "#commands/finance/providers.ts";
import { spawnCapture } from "#lib/spawn-capture.ts";

export const FINANCE_EXIT_CODES = { ok: 0, error: 2 } as const;

export type OpCommandResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type OpRunner = (
  args: readonly string[],
  options?: { readonly stdin?: string },
) => Promise<OpCommandResult>;

export type FinanceAuthDeps = {
  readonly runOp?: OpRunner;
  readonly launchBrowserFlow?: (spec: FinanceProviderSpec) => Promise<void>;
  readonly acquireCredential?: (spec: FinanceProviderSpec) => Promise<string>;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
};

export type FinanceAuthOptions = {
  readonly dryRun?: boolean | undefined;
  readonly json?: boolean | undefined;
};

export type FinanceAuthResult = {
  readonly provider: FinanceProviderId;
  readonly displayName: string;
  readonly credentialClass: FinanceProviderSpec["credentialClass"];
  readonly vault: typeof FINANCES_AUTOMATION_VAULT;
  readonly itemTitle: string;
  readonly fieldLabel: string;
  readonly requiresLocalBrowser: boolean;
  readonly action: "dry-run" | "updated" | "created";
  readonly secretRedacted: true;
  readonly instructions: readonly string[];
};

const FORBIDDEN_PROVIDER_PATTERN = /okta|work[-_]?sso|sso/iu;

function sinkOut(deps: FinanceAuthDeps): (line: string) => void {
  return (
    deps.out ??
    ((line: string) => {
      console.log(line);
    })
  );
}

function sinkErr(deps: FinanceAuthDeps): (line: string) => void {
  return (
    deps.err ??
    ((line: string) => {
      console.error(line);
    })
  );
}

function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

async function defaultRunOp(
  args: readonly string[],
  options?: { readonly stdin?: string },
): Promise<OpCommandResult> {
  if (options?.stdin === undefined) {
    return spawnCapture(["op", ...args]);
  }
  const child = Bun.spawn(["op", ...args], {
    stdin: new Response(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    readStreamText(child.stdout),
    readStreamText(child.stderr),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function defaultLaunchBrowserFlow(
  spec: FinanceProviderSpec,
): Promise<void> {
  if (process.platform === "darwin") {
    const proc = Bun.spawn(["open", spec.loginUrl], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    await proc.exited;
  }
}

async function defaultAcquireCredential(
  spec: FinanceProviderSpec,
): Promise<string> {
  if (process.stdin.isTTY) {
    throw new Error(
      `Interactive stdin capture requires piping the refreshed ${spec.fieldLabel} over stdin (e.g. \`pbpaste | toolkit finance auth ${spec.id}\`) so secrets never appear in shell history or argv.`,
    );
  }
  return new Response(Bun.stdin.stream()).text();
}

function buildOpItemTemplate(
  spec: FinanceProviderSpec,
  secretValue: string,
): string {
  return JSON.stringify({
    title: spec.itemTitle,
    category: "API_CREDENTIAL",
    fields: [
      {
        id: spec.fieldLabel,
        label: spec.fieldLabel,
        type: "CONCEALED",
        value: secretValue,
      },
      {
        id: "provider",
        label: "provider",
        type: "STRING",
        value: spec.id,
      },
      {
        id: "credential_class",
        label: "credential_class",
        type: "STRING",
        value: spec.credentialClass,
      },
    ],
  });
}

async function persistToFinancesVault(
  spec: FinanceProviderSpec,
  secretValue: string,
  runOp: OpRunner,
): Promise<"updated" | "created"> {
  assertVaultIsolation(spec);
  assertSafeCredentialPayload(secretValue);

  const probe = await runOp([
    "item",
    "get",
    spec.itemTitle,
    "--vault",
    FINANCES_AUTOMATION_VAULT,
    "--format",
    "json",
  ]);

  const template = buildOpItemTemplate(spec, secretValue);

  if (probe.exitCode === 0) {
    const editResult = await runOp(
      ["item", "edit", spec.itemTitle, "--vault", FINANCES_AUTOMATION_VAULT],
      { stdin: template },
    );
    if (editResult.exitCode !== 0) {
      throw new Error(
        `op item edit failed (exit ${String(editResult.exitCode)}): ${redactSecrets(editResult.stderr.trim(), [secretValue])}`,
      );
    }
    return "updated";
  }

  const createResult = await runOp(
    ["item", "create", "--vault", FINANCES_AUTOMATION_VAULT, "-"],
    { stdin: template },
  );
  if (createResult.exitCode !== 0) {
    throw new Error(
      `op item create failed (exit ${String(createResult.exitCode)}): ${redactSecrets(createResult.stderr.trim(), [secretValue])}`,
    );
  }
  return "created";
}

function formatAuthText(result: FinanceAuthResult): string[] {
  const lines = [
    `Provider:     ${result.displayName} (${result.provider})`,
    `Class:        ${result.credentialClass}`,
    `1P Vault:     ${result.vault}`,
    `1P Item:      ${result.itemTitle} [field: ${result.fieldLabel}]`,
    `Browser MFA:  ${result.requiresLocalBrowser ? "required (personal MacBook)" : "not required"}`,
    `Status:       ${result.action} (secret value redacted)`,
    "Instructions:",
  ];
  for (const step of result.instructions) {
    lines.push(`  - ${step}`);
  }
  return lines;
}

function buildAuthResult(
  spec: FinanceProviderSpec,
  action: FinanceAuthResult["action"],
): FinanceAuthResult {
  return {
    provider: spec.id,
    displayName: spec.displayName,
    credentialClass: spec.credentialClass,
    vault: spec.vault,
    itemTitle: spec.itemTitle,
    fieldLabel: spec.fieldLabel,
    requiresLocalBrowser: spec.requiresLocalBrowser,
    action,
    secretRedacted: true,
    instructions: spec.instructions,
  };
}

function emitAuthResult(
  result: FinanceAuthResult,
  json: boolean | undefined,
  out: (line: string) => void,
): void {
  if (json === true) {
    out(JSON.stringify(result, null, 2));
    return;
  }
  for (const line of formatAuthText(result)) {
    out(line);
  }
}

function resolveRequestedProvider(
  providerArg: string | undefined,
  err: (line: string) => void,
): FinanceProviderSpec | null {
  if (providerArg === undefined || providerArg.trim().length === 0) {
    const supported = listFinanceProviders()
      .map((p) => p.id)
      .join(", ");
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
    const supported = listFinanceProviders()
      .map((p) => p.id)
      .join(", ");
    err(
      `Error: unknown provider '${providerArg}'. Supported providers: ${supported}`,
    );
    return null;
  }
  return spec;
}

export async function financeAuthCommand(
  providerArg: string | undefined,
  options: FinanceAuthOptions,
  deps: FinanceAuthDeps = {},
): Promise<number> {
  const out = sinkOut(deps);
  const err = sinkErr(deps);
  const spec = resolveRequestedProvider(providerArg, err);
  if (spec === null) {
    return FINANCE_EXIT_CODES.error;
  }

  let acquiredSecret: string | undefined;
  try {
    assertVaultIsolation(spec);

    if (options.dryRun === true) {
      emitAuthResult(buildAuthResult(spec, "dry-run"), options.json, out);
      return FINANCE_EXIT_CODES.ok;
    }

    if (spec.requiresLocalBrowser) {
      const launchBrowser = deps.launchBrowserFlow ?? defaultLaunchBrowserFlow;
      await launchBrowser(spec);
    }

    const acquire = deps.acquireCredential ?? defaultAcquireCredential;
    const rawSecret = await acquire(spec);
    acquiredSecret = rawSecret.trim();
    const runOp = deps.runOp ?? defaultRunOp;
    const action = await persistToFinancesVault(spec, acquiredSecret, runOp);

    emitAuthResult(buildAuthResult(spec, action), options.json, out);
    return FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const safeMessage = redactSecrets(
      rawMessage,
      acquiredSecret === undefined ? [] : [acquiredSecret],
    );
    err(`Error: ${safeMessage}`);
    return FINANCE_EXIT_CODES.error;
  }
}
