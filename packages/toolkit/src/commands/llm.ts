import { parseArgs } from "node:util";
import { resolveCredentialValues } from "#lib/credentials.ts";
import { syncGatewayCa, type ProxyCommandRunner } from "#lib/llm/proxy-ca.ts";
import { listQuotas, pushGrokUsage } from "#lib/llm/quotas.ts";
import {
  buildGatewayProxyEnv,
  disableGatewayProxy,
  enableGatewayProxy,
  formatGatewayProxyEnv,
  GatewayProxyCliSchema,
  GatewayProxyEnvFormatSchema,
  gatewayProxyStatus,
  requiredTrustFileForCli,
  resolveEffectiveGatewayProxy,
  resolveGatewayProxyPaths,
  type GatewayProxyPaths,
  type GatewayProxyStatus,
} from "#lib/llm/proxy-env.ts";

const LLM_HELP = `
toolkit llm — manage workstation LLM gateway proxy and CA trust

Usage:
  toolkit llm proxy env <cli> [--format sh|fish|powershell|json]
  toolkit llm proxy sync-ca [--url <admin-url>] [--json]
  toolkit llm proxy enable [--proxy-url <url>] [--admin-url <url>] [--json]
  toolkit llm proxy disable [--json]
  toolkit llm proxy status [--json]
  toolkit llm quotas list --json
  toolkit llm quotas push-grok

Supported CLIs:
  claude, codex, grok, agy, muse, kimi

Notes:
  - Config lives at ~/.toolkit/llm-gateway/config.json; CA files live at
    ~/.toolkit/llm-gateway/ca.pem and ~/.toolkit/llm-gateway/ca-bundle.pem.
  - Setting LLM_GATEWAY_PROXY_URL overrides config.json and activates proxy
    env output for that shell or command without modifying config.json.
  - \`proxy env\` prints nothing (or \`{}\` for --format json) when disabled,
    and exits 1 when enabled if the required CA file has not been synced.
`.trim();

type LlmCommandDeps = {
  readonly paths?: GatewayProxyPaths | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly fetchImpl?:
    | ((input: string, init?: RequestInit) => Promise<Response>)
    | undefined;
  readonly runner?: ProxyCommandRunner | undefined;
  readonly readFileText?:
    | ((filePath: string) => Promise<string | null>)
    | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly stderr?: ((line: string) => void) | undefined;
  readonly adminToken?: string | undefined;
  readonly grokUsage?: (() => Promise<string>) | undefined;
};

function defaultStdout(line: string): void {
  console.log(line);
}

function defaultStderr(line: string): void {
  console.error(line);
}

function formatStatusText(status: GatewayProxyStatus): string {
  const effectiveLabel = status.effectiveEnabled ? "enabled" : "disabled";
  const overrideNote =
    status.envOverrideUrl === null
      ? ""
      : ` (overridden by LLM_GATEWAY_PROXY_URL=${status.envOverrideUrl})`;
  const caCertState = status.ca.certExists
    ? status.ca.notAfter === null
      ? "present"
      : `present (valid to ${status.ca.notAfter})`
    : "missing (run `toolkit llm proxy sync-ca`)";
  const caBundleState = status.ca.bundleExists
    ? "present"
    : "missing (run `toolkit llm proxy sync-ca`)";
  return [
    `Gateway proxy: ${effectiveLabel}${overrideNote}`,
    `Proxy URL:     ${status.proxyUrl}`,
    `Admin URL:     ${status.adminUrl}`,
    `Config:        ${status.paths.configFile} (${status.configExists ? (status.enabled ? "enabled" : "disabled") : "not created"})`,
    `CA cert:       ${status.paths.caCert} (${caCertState})`,
    `CA bundle:     ${status.paths.caBundle} (${caBundleState})`,
    `CLIs:          ${status.supportedClis.join(", ")}`,
  ].join("\n");
}

async function handleProxyEnv(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      format: { type: "string", default: "sh" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const writeOut = deps.stdout ?? defaultStdout;
  const writeErr = deps.stderr ?? defaultStderr;
  if (values.help) {
    writeOut(LLM_HELP);
    return;
  }
  const format = GatewayProxyEnvFormatSchema.parse(values.format);
  const cliName = positionals[0];
  if (cliName === undefined || positionals.length > 1) {
    throw new Error(
      "Usage: toolkit llm proxy env <cli> [--format sh|fish|powershell|json]",
    );
  }
  const paths =
    deps.paths ??
    resolveGatewayProxyPaths({ platform: deps.platform, env: deps.env });
  const effective = await resolveEffectiveGatewayProxy({
    paths,
    env: deps.env,
  });
  if (!effective.enabled) {
    if (format === "json") writeOut("{}");
    return;
  }
  const parsedCli = GatewayProxyCliSchema.safeParse(cliName);
  if (!parsedCli.success) {
    if (format === "json") writeOut("{}");
    return;
  }
  const trustFile = requiredTrustFileForCli(parsedCli.data, paths);
  if (!(await Bun.file(trustFile).exists())) {
    writeErr(
      `llm proxy: gateway proxy is enabled for ${parsedCli.data}, but ${trustFile} is missing. Run \`toolkit llm proxy sync-ca\`, or disable it with \`toolkit llm proxy disable\`.`,
    );
    process.exitCode = 1;
    return;
  }
  const vars = buildGatewayProxyEnv(parsedCli.data, {
    proxyUrl: effective.proxyUrl,
    paths,
  });
  writeOut(formatGatewayProxyEnv(vars, format));
}

const COMMON_FLAGS = {
  json: { type: "boolean" as const, default: false },
  help: { type: "boolean" as const, short: "h", default: false },
};

function getPaths(deps: LlmCommandDeps): GatewayProxyPaths {
  return (
    deps.paths ??
    resolveGatewayProxyPaths({ platform: deps.platform, env: deps.env })
  );
}

function parseCommonFlags(args: readonly string[]): {
  json: boolean;
  help: boolean;
} {
  const { values } = parseArgs({ args: [...args], options: COMMON_FLAGS });
  return { json: values.json, help: values.help };
}

async function handleProxySyncCa(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const { values } = parseArgs({
    args: [...args],
    options: { url: { type: "string" }, ...COMMON_FLAGS },
  });
  const writeOut = deps.stdout ?? defaultStdout;
  if (values.help) {
    writeOut(LLM_HELP);
    return;
  }
  const result = await syncGatewayCa({
    adminUrl: values.url,
    paths: getPaths(deps),
    platform: deps.platform,
    fetchImpl: deps.fetchImpl,
    runner: deps.runner,
    readFileText: deps.readFileText,
  });
  if (values.json) {
    writeOut(JSON.stringify(result, null, 2));
    return;
  }
  writeOut(
    [
      `Synced gateway CA from ${result.sourceUrl}`,
      `  CA cert:   ${result.caCertPath}`,
      `  CA bundle: ${result.caBundlePath} (${String(result.certificateCount)} certificates)`,
    ].join("\n"),
  );
}

async function handleProxyEnable(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      "proxy-url": { type: "string" },
      "admin-url": { type: "string" },
      ...COMMON_FLAGS,
    },
  });
  const writeOut = deps.stdout ?? defaultStdout;
  if (values.help) {
    writeOut(LLM_HELP);
    return;
  }
  const paths = getPaths(deps);
  const config = await enableGatewayProxy({
    paths,
    proxyUrl: values["proxy-url"],
    adminUrl: values["admin-url"],
  });
  const caCertExists = await Bun.file(paths.caCert).exists();
  const caBundleExists = await Bun.file(paths.caBundle).exists();
  if (values.json) {
    writeOut(
      JSON.stringify(
        { config, configFile: paths.configFile, caCertExists, caBundleExists },
        null,
        2,
      ),
    );
    return;
  }
  const lines = [
    `Enabled LLM gateway proxy (${paths.configFile})`,
    `  Proxy URL: ${config.proxyUrl}`,
    `  Admin URL: ${config.adminUrl}`,
  ];
  if (!caCertExists || !caBundleExists) {
    lines.push(
      "  Note: CA files are not synced yet; run `toolkit llm proxy sync-ca` before launching agents.",
    );
  }
  writeOut(lines.join("\n"));
}

async function handleProxyDisable(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const flags = parseCommonFlags(args);
  const writeOut = deps.stdout ?? defaultStdout;
  if (flags.help) {
    writeOut(LLM_HELP);
    return;
  }
  const paths = getPaths(deps);
  const config = await disableGatewayProxy({ paths });
  if (flags.json) {
    writeOut(JSON.stringify({ config, configFile: paths.configFile }, null, 2));
    return;
  }
  const envOverride = (deps.env ?? Bun.env)["LLM_GATEWAY_PROXY_URL"];
  const lines = [`Disabled LLM gateway proxy (${paths.configFile})`];
  if (envOverride !== undefined && envOverride.trim().length > 0) {
    lines.push(
      `  Note: LLM_GATEWAY_PROXY_URL is still set in this shell (${envOverride}); unset it to bypass the proxy here.`,
    );
  }
  writeOut(lines.join("\n"));
}

async function handleProxyStatus(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const flags = parseCommonFlags(args);
  const writeOut = deps.stdout ?? defaultStdout;
  if (flags.help) {
    writeOut(LLM_HELP);
    return;
  }
  const status = await gatewayProxyStatus({
    paths: getPaths(deps),
    env: deps.env,
  });
  writeOut(
    flags.json ? JSON.stringify(status, null, 2) : formatStatusText(status),
  );
}

async function handleProxySubcommand(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const action = args[0];
  const writeOut = deps.stdout ?? defaultStdout;
  if (action === undefined || action === "--help" || action === "-h") {
    writeOut(LLM_HELP);
    return;
  }
  const tail = args.slice(1);
  switch (action) {
    case "env":
      await handleProxyEnv(tail, deps);
      return;
    case "sync-ca":
      await handleProxySyncCa(tail, deps);
      return;
    case "enable":
      await handleProxyEnable(tail, deps);
      return;
    case "disable":
      await handleProxyDisable(tail, deps);
      return;
    case "status":
      await handleProxyStatus(tail, deps);
      return;
    default:
      throw new Error(
        `Unknown llm proxy action "${action}". Expected env, sync-ca, enable, disable, or status.`,
      );
  }
}

async function adminToken(deps: LlmCommandDeps): Promise<string> {
  if (deps.adminToken !== undefined && deps.adminToken.length > 0)
    return deps.adminToken;
  const values = await resolveCredentialValues(["LLM_GATEWAY_ADMIN_TOKEN"]);
  const token = values["LLM_GATEWAY_ADMIN_TOKEN"];
  if (token === undefined || token.length === 0) {
    throw new Error("LLM gateway admin token is empty.");
  }
  return token;
}

async function handleQuotas(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const action = args[0];
  const writeOut = deps.stdout ?? defaultStdout;
  if (action === undefined || action === "--help" || action === "-h") {
    writeOut(LLM_HELP);
    return;
  }
  const status = await gatewayProxyStatus({
    paths: getPaths(deps),
    env: deps.env,
  });
  const token = await adminToken(deps);
  if (action === "list") {
    const quotas = await listQuotas({
      adminUrl: status.adminUrl,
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

export async function handleLlmCommand(
  subcommand: string | undefined,
  args: string[],
  deps: LlmCommandDeps = {},
): Promise<void> {
  const writeOut = deps.stdout ?? defaultStdout;
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h"
  ) {
    writeOut(LLM_HELP);
    return;
  }
  if (subcommand === "proxy") {
    await handleProxySubcommand(args, deps);
    return;
  }
  if (subcommand === "quotas") {
    await handleQuotas(args, deps);
    return;
  }
  throw new Error(
    `Unknown llm subcommand "${subcommand}". Expected proxy or quotas.`,
  );
}
