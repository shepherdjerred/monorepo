import { parseArgs } from "node:util";
import { handleQuotas } from "#commands/llm-quotas.ts";
import {
  reportFleetHeartbeat,
  type FleetHeartbeatDeps,
} from "#lib/llm/fleet-heartbeat.ts";
import {
  GatewayProxyCliSchema,
  requiredTrustFilesForCli,
} from "#lib/llm/proxy-clis.ts";
import { syncGatewayCa, type ProxyCommandRunner } from "#lib/llm/proxy-ca.ts";
import {
  buildGatewayProxyEnv,
  disableGatewayProxy,
  enableGatewayProxy,
  formatGatewayProxyEnv,
  GatewayProxyEnvFormatSchema,
  gatewayProxyStatus,
  resolveEffectiveGatewayProxy,
  resolveGatewayProxyPaths,
  type GatewayProxyPaths,
  type GatewayProxyStatus,
} from "#lib/llm/proxy-env.ts";

const LLM_HELP = `
toolkit llm — manage workstation LLM gateway proxy and CA trust

Usage:
  toolkit llm proxy env [--cli] <cli> [--format sh|fish|powershell|cmd|json] [--launch-id <id>] [--terminal-id <id>] [--agent-key <key>]
  toolkit llm proxy sync-ca [--url <admin-url>] [--json]
  toolkit llm proxy enable [--proxy-url <url>] [--admin-url <url>] [--json]
  toolkit llm proxy disable [--json]
  toolkit llm proxy status [--json]
  toolkit llm quotas list --json
  toolkit llm quotas push-grok

Supported CLIs:
  claude, codex, grok (alias: agent), agy, muse, ant, browser-use

Notes:
  - Config lives at ~/.toolkit/llm-gateway/config.json; CA files live at
    ~/.toolkit/llm-gateway/ca.pem and ~/.toolkit/llm-gateway/ca-bundle.pem.
  - Setting LLM_GATEWAY_PROXY_URL overrides config.json and activates proxy
    env output for that shell or command without modifying config.json.
  - \`proxy env\` tags the proxy URL with this device's short hostname as its
    username (\`http://<host>:x@...\`) so the gateway records it as
    caller_host. A URL that already has a username is kept as is.
  - \`proxy env\` prints nothing (or \`{}\` for --format json) when disabled,
    and exits 1 when enabled if the required CA file has not been synced.
`.trim();

type LlmCommandDeps = FleetHeartbeatDeps & {
  readonly paths?: GatewayProxyPaths | undefined;
  readonly runner?: ProxyCommandRunner | undefined;
  readonly readFileText?:
    | ((filePath: string) => Promise<string | null>)
    | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly stderr?: ((line: string) => void) | undefined;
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
    `Caller host:   ${status.callerHost} (proxy URL username; the gateway's caller_host)`,
    `Admin URL:     ${status.adminUrl}`,
    `Config:        ${status.paths.configFile} (${status.configExists ? (status.enabled ? "enabled" : "disabled") : "not created"})`,
    `CA cert:       ${status.paths.caCert} (${caCertState})`,
    `CA bundle:     ${status.paths.caBundle} (${caBundleState})`,
    `CLIs:          ${status.supportedClis.join(", ")}`,
  ].join("\n");
}

function resolveProxyEnvCliArg(
  cliFlag: string | undefined,
  positionals: readonly string[],
): string {
  const cliName =
    cliFlag === undefined
      ? positionals.length === 1
        ? positionals[0]
        : undefined
      : positionals.length === 0
        ? cliFlag
        : undefined;
  if (cliName === undefined || cliName.trim().length === 0) {
    throw new Error(
      "Usage: toolkit llm proxy env [--cli] <cli> [--format sh|fish|powershell|cmd|json] [--launch-id <id>] [--terminal-id <id>] [--agent-key <key>]",
    );
  }
  return cliName;
}

async function handleProxyEnv(
  args: readonly string[],
  deps: LlmCommandDeps,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      cli: { type: "string" },
      format: { type: "string", default: "sh" },
      "launch-id": { type: "string" },
      "terminal-id": { type: "string" },
      "agent-key": { type: "string" },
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
  const cliName = resolveProxyEnvCliArg(values.cli, positionals);
  const env = deps.env ?? Bun.env;
  const paths =
    deps.paths ?? resolveGatewayProxyPaths({ platform: deps.platform, env });
  const effective = await resolveEffectiveGatewayProxy({
    paths,
    env,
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
  for (const trustFile of requiredTrustFilesForCli(parsedCli.data, paths)) {
    if (!(await Bun.file(trustFile).exists())) {
      writeErr(
        `llm proxy: gateway proxy is enabled for ${parsedCli.data}, but ${trustFile} is missing. Run \`toolkit llm proxy sync-ca\`, or disable it with \`toolkit llm proxy disable\`.`,
      );
      process.exitCode = 1;
      return;
    }
  }
  const vars = buildGatewayProxyEnv(parsedCli.data, {
    proxyUrl: effective.proxyUrl,
    callerHost: deps.callerHost,
    launchId: values["launch-id"],
    terminalId: values["terminal-id"],
    agentKey: values["agent-key"],
    env,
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
  const paths = getPaths(deps);
  const result = await syncGatewayCa({
    adminUrl: values.url,
    paths,
    platform: deps.platform,
    fetchImpl: deps.fetchImpl,
    runner: deps.runner,
    readFileText: deps.readFileText,
  });
  writeOut(
    values.json
      ? JSON.stringify(result, null, 2)
      : [
          `Synced gateway CA from ${result.sourceUrl}`,
          `  CA cert:   ${result.caCertPath}`,
          `  CA bundle: ${result.caBundlePath} (${String(result.certificateCount)} certificates)`,
        ].join("\n"),
  );
  await reportFleetHeartbeat(paths, values.url, deps);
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
    await handleQuotas(args, deps, LLM_HELP);
    return;
  }
  throw new Error(
    `Unknown llm subcommand "${subcommand}". Expected proxy or quotas.`,
  );
}
