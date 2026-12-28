import { parseArgs } from "node:util";
import {
  directCliEnv,
  directCliReason,
  GatewayProxyCliSchema,
  requiredTrustFilesForCli,
} from "#lib/llm/proxy-clis.ts";
import {
  buildGatewayProxyEnv,
  formatGatewayProxyEnv,
  GatewayProxyEnvFormatSchema,
  resolveEffectiveGatewayProxy,
  resolveGatewayProxyPaths,
  type GatewayProxyPaths,
} from "#lib/llm/proxy-env.ts";

export const LLM_HELP = `
toolkit llm — manage workstation LLM gateway proxy and CA trust

Usage:
  toolkit llm proxy env [--cli] <cli> [--format sh|fish|powershell|cmd|json] [--launch-id <id>] [--terminal-id <id>] [--agent-key <key>]
  toolkit llm proxy sync-ca [--url <admin-url>] [--json]
  toolkit llm proxy enable [--proxy-url <url>] [--admin-url <url>] [--json]
  toolkit llm proxy disable [--json]
  toolkit llm proxy status [--json]
  toolkit llm quotas list --json
  toolkit llm quotas push-grok
  toolkit llm keys [plan|reconcile] [--help]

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
  - \`ant\` goes direct on macOS and Windows; \`proxy status\` says why.
`.trim();

type ProxyEnvDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly callerHost?: string | undefined;
  readonly paths?: GatewayProxyPaths | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly stderr?: ((line: string) => void) | undefined;
};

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

export async function handleProxyEnv(
  args: readonly string[],
  deps: ProxyEnvDeps = {},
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
  const writeOut = deps.stdout ?? console.log;
  const writeErr = deps.stderr ?? console.error;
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
  if (directCliReason(parsedCli.data, deps.platform) !== null) {
    const direct = directCliEnv(effective.proxyUrl, env);
    const text = formatGatewayProxyEnv(direct, format);
    if (text !== "") writeOut(text);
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
