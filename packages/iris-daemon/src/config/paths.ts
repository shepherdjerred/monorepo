import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type IrisDaemonConfig = {
  readonly irisHome: string;
  readonly secretsDir: string;
  readonly chatsDir: string;
  readonly approvalsDir: string;
  readonly workspaceDir: string;
  readonly runDir: string;
  readonly brokerSocketPath: string;
  readonly indexDbPath: string;
  readonly binDir: string;
  readonly webDistDir: string;
  readonly host: string;
  readonly port: number;
  readonly llmGatewayUrl: string;
  readonly llmGatewayApiKey: string;
  readonly llmGatewayAdminToken: string;
  readonly hostName: string;
  readonly operatorLogins: readonly string[];
  readonly defaultDeepModel: string;
  readonly defaultFastModel: string;
  readonly maxSteps: number;
  readonly kvmTargetUrl: string;
  readonly kvmProxyPort: number;
  readonly kvmEmbedUrl: string;
  readonly vaultRequestSocketPath: string;
  readonly vaultBrokerTokenPath: string;
  readonly vaultPublicUrl: string;
  readonly irisPublicUrl: string;
  readonly photonProjectId: string;
  readonly photonProjectSecret: string;
  readonly photonOwners: readonly string[];
  readonly fixtureMode: boolean;
};

function parseDotEnv(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const rawVal = line.slice(eqIdx + 1).trim();
    const unquoted =
      (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'"))
        ? rawVal.slice(1, -1)
        : rawVal;
    if (key !== "") {
      result[key] = unquoted;
    }
  }
  return result;
}

async function readOptionalEnvFile(
  filePath: string,
): Promise<Record<string, string>> {
  try {
    const raw = await readFile(filePath, "utf8");
    return parseDotEnv(raw);
  } catch {
    return {};
  }
}

export async function readIrisSecretsEnv(
  secretsDir: string,
): Promise<Record<string, string>> {
  return readOptionalEnvFile(path.join(secretsDir, "env"));
}

export async function loadDaemonConfig(
  overrides: Partial<IrisDaemonConfig> = {},
): Promise<IrisDaemonConfig> {
  const irisHome =
    overrides.irisHome ??
    Bun.env["IRIS_HOME"] ??
    path.join(os.homedir(), ".iris");
  const secretsDir = path.join(irisHome, "secrets");
  const secretEnv = await readIrisSecretsEnv(secretsDir);

  const getSetting = (key: string, fallback = ""): string => {
    const fromEnv = Bun.env[key]?.trim();
    if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
    const fromFile = secretEnv[key]?.trim();
    if (fromFile !== undefined && fromFile !== "") return fromFile;
    return fallback;
  };

  const portRaw = Number(getSetting("IRIS_PORT", "8443"));
  const port = Number.isInteger(portRaw) && portRaw > 0 ? portRaw : 8443;

  const loginsRaw = getSetting("IRIS_OPERATOR_LOGINS", "");
  const operatorLogins = loginsRaw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item !== "");

  const maxStepsRaw = Number(getSetting("IRIS_MAX_STEPS", "200"));
  const maxSteps =
    Number.isInteger(maxStepsRaw) && maxStepsRaw >= 1
      ? Math.min(500, maxStepsRaw)
      : 200;

  const kvmProxyPortRaw = Number(getSetting("IRIS_KVM_PROXY_PORT", "8444"));
  const kvmProxyPort =
    Number.isInteger(kvmProxyPortRaw) && kvmProxyPortRaw > 0
      ? kvmProxyPortRaw
      : 8444;

  const photonOwnersRaw = getSetting("IRIS_PHOTON_OWNERS", "");
  const photonOwners = photonOwnersRaw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");

  return {
    irisHome,
    secretsDir,
    chatsDir: path.join(irisHome, "chats"),
    approvalsDir: path.join(irisHome, "approvals"),
    workspaceDir: path.join(irisHome, "workspace"),
    runDir: path.join(irisHome, "run"),
    brokerSocketPath: path.join(irisHome, "run", "broker.sock"),
    indexDbPath: path.join(irisHome, "index.sqlite"),
    binDir: getSetting("IRIS_BIN_DIR", path.join(irisHome, "app", "bin")),
    webDistDir: getSetting(
      "IRIS_WEB_DIST_DIR",
      path.join(irisHome, "app", "web"),
    ),
    host: getSetting("IRIS_HOST", "127.0.0.1"),
    port,
    llmGatewayUrl: getSetting(
      "LLM_GATEWAY_URL",
      "https://llm-gateway.tailnet-1a49.ts.net",
    ),
    llmGatewayApiKey: getSetting("LLM_GATEWAY_API_KEY", ""),
    llmGatewayAdminToken: getSetting("LLM_GATEWAY_ADMIN_TOKEN", ""),
    hostName: getSetting("IRIS_HOSTNAME", os.hostname()),
    operatorLogins,
    defaultDeepModel: getSetting("IRIS_DEEP_MODEL", "claude-sonnet-5-6"),
    defaultFastModel: getSetting("IRIS_FAST_MODEL", "gpt-6-luna"),
    maxSteps,
    kvmTargetUrl: getSetting("IRIS_KVM_TARGET_URL", ""),
    kvmProxyPort,
    kvmEmbedUrl: getSetting("IRIS_KVM_EMBED_URL", ""),
    vaultRequestSocketPath: getSetting(
      "IRIS_VAULT_REQUEST_SOCK",
      "/private/var/run/iris-vault/request.sock",
    ),
    vaultBrokerTokenPath: getSetting(
      "IRIS_VAULT_BROKER_TOKEN_PATH",
      path.join(secretsDir, "broker-vault-token"),
    ),
    vaultPublicUrl: getSetting(
      "IRIS_VAULT_URL",
      "https://jobs.tailnet-1a49.ts.net:8445",
    ),
    irisPublicUrl: getSetting(
      "IRIS_PUBLIC_URL",
      `https://jobs.tailnet-1a49.ts.net:${String(port)}`,
    ),
    photonProjectId: getSetting("PHOTON_PROJECT_ID", ""),
    photonProjectSecret: getSetting("PHOTON_PROJECT_SECRET", ""),
    photonOwners,
    fixtureMode: getSetting("IRIS_FIXTURE_MODE", "") === "1",
    ...overrides,
  };
}

export async function ensureIrisDirectories(
  config: IrisDaemonConfig,
): Promise<void> {
  await mkdir(config.irisHome, { recursive: true, mode: 0o700 });
  await mkdir(config.secretsDir, { recursive: true, mode: 0o700 });
  await mkdir(path.join(config.chatsDir, "home", "outputs"), {
    recursive: true,
  });
  await mkdir(path.join(config.chatsDir, "topics"), { recursive: true });
  await mkdir(config.approvalsDir, { recursive: true, mode: 0o700 });
  await mkdir(config.workspaceDir, { recursive: true });
  await mkdir(config.runDir, { recursive: true, mode: 0o700 });
}
