import type { GatewayFetch } from "@shepherdjerred/llm-policy/gateway-admin";
import { runKeysCommand } from "@shepherdjerred/llm-policy/keys-command";
import { listQuotas, pushGrokUsage } from "@shepherdjerred/llm-policy/quotas";
import type { VirtualKeysDesiredState } from "@shepherdjerred/llm-policy/schema";
import { openOnePasswordVault } from "@shepherdjerred/llm-policy/secret-vault";
import type { OpenVault } from "@shepherdjerred/llm-policy/virtual-keys";
import {
  assertTrustedGatewayOrigin,
  trustedGatewayOrigin,
} from "#lib/llm/gateway-origin.ts";
import {
  opServiceToken,
  resolutionContext,
  resolveCredentialValues,
} from "#lib/credentials.ts";
import { HOMELAB_VAULT_ID } from "#lib/llm/credential-specs.ts";
import {
  gatewayProxyStatus,
  resolveGatewayProxyPaths,
  type GatewayProxyPaths,
} from "#lib/llm/proxy-env.ts";

type QuotaCommandDeps = {
  readonly paths?: GatewayProxyPaths | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly fetchImpl?:
    | ((input: string, init?: RequestInit) => Promise<Response>)
    | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly adminToken?: string | undefined;
  readonly grokUsage?: (() => Promise<string>) | undefined;
};

function quotaPaths(deps: {
  readonly paths?: GatewayProxyPaths | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): GatewayProxyPaths {
  return (
    deps.paths ??
    resolveGatewayProxyPaths({ platform: deps.platform, env: deps.env })
  );
}

async function adminToken(deps: {
  readonly adminToken?: string | undefined;
}): Promise<string> {
  if (deps.adminToken !== undefined && deps.adminToken.length > 0) {
    return deps.adminToken;
  }
  const values = await resolveCredentialValues(["LLM_GATEWAY_ADMIN_TOKEN"]);
  const token = values["LLM_GATEWAY_ADMIN_TOKEN"];
  if (token === undefined || token.length === 0) {
    throw new Error("LLM gateway admin token is empty.");
  }
  return token;
}

function writeStdout(line: string): void {
  console.log(line);
}

function grokUsageJson(): string {
  const result = Bun.spawnSync(["grok", "usage", "--json"], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = result.stdout.toString();
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();
    throw new Error(
      `grok usage --json exited ${String(result.exitCode)}: ${stderr || stdout.trim()}`,
    );
  }
  return stdout;
}

export async function handleQuotas(
  args: readonly string[],
  deps: QuotaCommandDeps,
  helpText: string,
): Promise<void> {
  const action = args[0];
  const writeOut = deps.stdout ?? writeStdout;
  if (action === undefined || action === "--help" || action === "-h") {
    writeOut(helpText);
    return;
  }
  const status = await gatewayProxyStatus({
    paths: quotaPaths(deps),
    env: deps.env,
  });
  assertTrustedGatewayOrigin(status.adminUrl);
  const token = await adminToken(deps);
  if (action === "list") {
    const quotas = await listQuotas({
      adminUrl: status.adminUrl,
      trustedOrigin: trustedGatewayOrigin,
      token,
      fetchImpl: deps.fetchImpl,
    });
    writeOut(JSON.stringify(quotas));
    return;
  }
  if (action === "push-grok") {
    const body = deps.grokUsage ? await deps.grokUsage() : grokUsageJson();
    await pushGrokUsage({
      adminUrl: status.adminUrl,
      trustedOrigin: trustedGatewayOrigin,
      token,
      body,
      fetchImpl: deps.fetchImpl,
    });
    writeOut(JSON.stringify({ status: "recorded" }));
    return;
  }
  throw new Error(
    `Unknown llm quotas action "${action}". Expected list or push-grok.`,
  );
}

export type KeysCommandDeps = {
  readonly paths?: GatewayProxyPaths | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly fetchImpl?: GatewayFetch | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly adminToken?: string | undefined;
  readonly desired?: VirtualKeysDesiredState | undefined;
  readonly openVault?: OpenVault | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
};

export async function handleKeys(
  args: readonly string[],
  deps: KeysCommandDeps,
): Promise<void> {
  const given = deps.adminToken;
  await runKeysCommand(args, {
    resolveAdminUrl: async () => {
      const status = await gatewayProxyStatus({
        paths: quotaPaths(deps),
        env: deps.env,
      });
      return status.adminUrl;
    },
    trustedOrigin: trustedGatewayOrigin,
    resolveAdminToken:
      given === undefined
        ? () => adminToken(deps)
        : () => Promise.resolve(given),
    openVault:
      deps.openVault ??
      ((options) =>
        openOnePasswordVault({
          ...options,
          vaultId: HOMELAB_VAULT_ID,
          resolveToken: async () =>
            opServiceToken(await resolutionContext(undefined)),
        })),
    fetchImpl: deps.fetchImpl,
    stdout: deps.stdout ?? writeStdout,
    desired: deps.desired,
    sleep: deps.sleep,
  });
}
