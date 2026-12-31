/** Which registered credentials each toolkit command needs. */

import { namedIdentityFromArgs } from "#lib/discord/identity.ts";

export const TEMPORAL_IN_CLUSTER_ADDRESS =
  "temporal-temporal-server-service:7233";

function flagValue(args: readonly string[], flag: string): string | undefined {
  const boundary = args.indexOf("--");
  const candidates = boundary === -1 ? args : args.slice(0, boundary);
  let value: string | undefined;
  for (const [index, argument] of candidates.entries()) {
    if (argument === flag) value = candidates[index + 1];
    if (argument.startsWith(`${flag}=`)) {
      value = argument.slice(flag.length + 1);
    }
  }
  return value;
}

function temporalCredentialsFor(
  environment: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
): readonly string[] {
  const address =
    flagValue(args, "--address") ?? environment["TEMPORAL_ADDRESS"];
  if (
    address !== TEMPORAL_IN_CLUSTER_ADDRESS &&
    flagValue(args, "--tls") === "false"
  ) {
    throw new Error(
      "toolkit: refusing to resolve TEMPORAL_API_KEY with --tls=false",
    );
  }
  return address === TEMPORAL_IN_CLUSTER_ADDRESS ? [] : ["TEMPORAL_API_KEY"];
}

const STATIC_COMMAND_CREDENTIALS: Readonly<Record<string, readonly string[]>> =
  {
    ci: ["WOODPECKER_TOKEN"],
    woodpecker: ["WOODPECKER_TOKEN"],
    argocd: ["ARGOCD_AUTH_TOKEN"],
    grafana: ["GRAFANA_API_KEY"],
    prom: ["GRAFANA_API_KEY"],
    loki: ["GRAFANA_API_KEY"],
    tempo: ["GRAFANA_API_KEY"],
    cf: ["CF_API_TOKEN"],
    edge: ["CF_API_TOKEN"],
    gsc: ["GSC_SERVICE_ACCOUNT_JSON"],
    insights: [
      "GSC_SERVICE_ACCOUNT_JSON",
      "BING_WEBMASTER_API_KEY",
      "CF_API_TOKEN",
    ],
  };

function bingCredentialsFor(
  subcommand: string | undefined,
  args: readonly string[],
): readonly string[] {
  if (subcommand === "indexnow") {
    return flagValue(args, "--key") === undefined ? ["INDEXNOW_KEY"] : [];
  }
  return ["BING_WEBMASTER_API_KEY"];
}

function discordCredentialsFor(
  subcommand: string | undefined,
  args: readonly string[],
): readonly string[] {
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help"
  ) {
    return [];
  }
  if (subcommand === "daemon") {
    const action = args[0] === "daemon" ? args[1] : args[0];
    if (
      action === "status" ||
      action === "stop" ||
      action === "--help" ||
      action === "-h" ||
      action === "help"
    ) {
      return [];
    }
  }
  // A named identity resolves its own token, and only when its daemon starts.
  if (namedIdentityFromArgs(args) !== undefined) return [];
  if (args.includes("--password-login")) return [];
  return args.includes("--user-only")
    ? ["DISCORD_USER_TOKEN"]
    : ["DISCORD_BOT_TOKEN", "DISCORD_USER_TOKEN"];
}

/** llm-gateway developer access for a local model-calling child process. */
export const LLM_GATEWAY_CREDENTIALS = [
  "LLM_GATEWAY_URL",
  "LLM_GATEWAY_API_KEY",
  "LLM_GATEWAY_HOST",
] as const;

/**
 * `mc build` verbs that ask a vision model (judge, critique, candidate
 * knockout) get gateway access; recording scores by eye needs none.
 */
function mcCredentialsFor(
  subcommand: string | undefined,
  args: readonly string[],
): readonly string[] {
  if (subcommand !== "build") return [];
  const verb = args[1];
  const callsModel =
    verb === "judge" ||
    (verb === "critique" && !args.includes("--scores")) ||
    (verb === "candidate" && args[3] === "knockout");
  return callsModel ? LLM_GATEWAY_CREDENTIALS : [];
}

function browserCredentialsFor(
  subcommand: string | undefined,
  args: readonly string[],
): readonly string[] {
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help" ||
    subcommand === "diff" ||
    subcommand === "setup" ||
    subcommand === "upgrade"
  ) {
    return [];
  }
  if (subcommand === "reports" && !args.includes("--local")) return [];
  if (subcommand === "daemon") {
    const action = args[0] === "daemon" ? args[1] : args[0];
    if (action !== "start") return [];
  }
  return ["BROWSER_DEVICE_TOKEN"];
}

export function requiredCredentialsFor(
  command: string,
  subcommand: string | undefined,
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
  args: readonly string[] = [],
): readonly string[] {
  const staticCredentials = STATIC_COMMAND_CREDENTIALS[command];
  if (staticCredentials !== undefined) return staticCredentials;
  switch (command) {
    case "temporal":
      return temporalCredentialsFor(environment, args);
    case "bing":
      return bingCredentialsFor(subcommand, args);
    case "perf":
      return subcommand === "local" ? [] : ["GOOGLE_WEB_INSIGHTS_API_KEY"];
    case "discord":
      return discordCredentialsFor(subcommand, args);
    case "mc":
      return mcCredentialsFor(subcommand, args);
    case "pr":
      return subcommand === "health" || subcommand === "land"
        ? ["WOODPECKER_TOKEN"]
        : [];
    default:
      return [];
  }
}

/**
 * Credentials that enhance a command when available (such as workstation fleet
 * heartbeats to Hub) without blocking local operation on hosts without
 * 1Password service-account enrollment.
 */
export function optionalCredentialsFor(
  command: string,
  subcommand: string | undefined,
  args: readonly string[] = [],
): readonly string[] {
  return command === "browser" ? browserCredentialsFor(subcommand, args) : [];
}
