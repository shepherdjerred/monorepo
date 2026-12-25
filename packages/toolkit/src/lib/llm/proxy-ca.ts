import { readFile } from "node:fs/promises";
import {
  DEFAULT_GATEWAY_ADMIN_URL,
  HttpUrlSchema,
  readGatewayProxyConfig,
  resolveGatewayProxyPaths,
  writeAtomicText,
  type GatewayProxyPaths,
} from "./proxy-env.ts";

const DARWIN_SYSTEM_ROOTS_KEYCHAIN =
  "/System/Library/Keychains/SystemRootCertificates.keychain";
const LINUX_SYSTEM_ROOT_PATHS = [
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
] as const;

const WINDOWS_SYSTEM_ROOTS_SCRIPT = [
  String.raw`$certs = if (Test-Path Cert:\LocalMachine\Root) {`,
  String.raw`  Get-ChildItem Cert:\LocalMachine\Root`,
  "} else {",
  "  $s = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root','LocalMachine');",
  "  $s.Open('ReadOnly');",
  "  try { @($s.Certificates) } finally { $s.Close() }",
  "};",
  "$certs | ForEach-Object {",
  "  '-----BEGIN CERTIFICATE-----';",
  "  [Convert]::ToBase64String($_.RawData, [Base64FormattingOptions]::InsertLineBreaks);",
  "  '-----END CERTIFICATE-----'",
  "}",
].join(" ");

/** `chezmoi apply` runs sync-ca, so an unreachable gateway must fail quickly. */
const CA_FETCH_TIMEOUT_MS = 15_000;

export type ProxyCommandRunner = (
  argv: readonly string[],
) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>;

type SyncGatewayCaResult = {
  readonly sourceUrl: string;
  readonly caCertPath: string;
  readonly caBundlePath: string;
  readonly certificateCount: number;
};

const PEM_CERT_CHAIN_RE =
  /^(?:-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n*)+$/u;
const PEM_BLOCK_BEGIN_RE = /-----BEGIN CERTIFICATE-----/gu;

export function validateCertificatePem(rawPem: string): string {
  const normalized = rawPem.replaceAll("\r\n", "\n").trim();
  if (
    !normalized.includes("-----BEGIN CERTIFICATE-----") ||
    !normalized.includes("-----END CERTIFICATE-----") ||
    !PEM_CERT_CHAIN_RE.test(normalized)
  ) {
    throw new Error(
      "Gateway CA response is not a valid PEM certificate (missing or invalid BEGIN/END CERTIFICATE block).",
    );
  }
  return `${normalized}\n`;
}

const defaultCommandRunner: ProxyCommandRunner = (argv) => {
  const proc = Bun.spawnSync([...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return Promise.resolve({
    exitCode: proc.exitCode,
    stdout: Buffer.from(proc.stdout).toString("utf8"),
    stderr: Buffer.from(proc.stderr).toString("utf8"),
  });
};

async function runOrThrow(
  runner: ProxyCommandRunner,
  argv: readonly string[],
): Promise<string> {
  const result = await runner(argv);
  if (result.exitCode !== 0) {
    throw new Error(
      `${argv[0] ?? "command"} failed (${String(result.exitCode)}): ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout;
}

async function defaultReadOptionalFile(
  filePath: string,
): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function readOsSystemRoots(
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly runner?: ProxyCommandRunner | undefined;
    readonly readFileText?:
      | ((filePath: string) => Promise<string | null>)
      | undefined;
  } = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const runner = options.runner ?? defaultCommandRunner;
  if (platform === "darwin") {
    return runOrThrow(runner, [
      "/usr/bin/security",
      "find-certificate",
      "-a",
      "-p",
      DARWIN_SYSTEM_ROOTS_KEYCHAIN,
    ]);
  }
  if (platform === "win32") {
    return runOrThrow(runner, [
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_SYSTEM_ROOTS_SCRIPT,
    ]);
  }
  const reader = options.readFileText ?? defaultReadOptionalFile;
  for (const candidate of LINUX_SYSTEM_ROOT_PATHS) {
    const text = await reader(candidate);
    if (text?.includes("-----BEGIN CERTIFICATE-----") === true) {
      return text;
    }
  }
  throw new Error(
    `Could not locate Linux system root certificates (checked ${LINUX_SYSTEM_ROOT_PATHS.join(", ")}).`,
  );
}

export async function syncGatewayCa(
  options: {
    readonly adminUrl?: string | undefined;
    readonly paths?: GatewayProxyPaths | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly fetchImpl?: ((url: string) => Promise<Response>) | undefined;
    readonly runner?: ProxyCommandRunner | undefined;
    readonly readFileText?:
      | ((filePath: string) => Promise<string | null>)
      | undefined;
  } = {},
): Promise<SyncGatewayCaResult> {
  const paths = options.paths ?? resolveGatewayProxyPaths();
  const config = await readGatewayProxyConfig(paths);
  const adminUrl = HttpUrlSchema.parse(
    options.adminUrl ?? config?.adminUrl ?? DEFAULT_GATEWAY_ADMIN_URL,
  );
  const sourceUrl = `${adminUrl.replace(/\/+$/u, "")}/ca.pem`;
  const fetchFn =
    options.fetchImpl ??
    ((url: string) =>
      fetch(url, { signal: AbortSignal.timeout(CA_FETCH_TIMEOUT_MS) }));
  const response = await fetchFn(sourceUrl);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch gateway CA from ${sourceUrl}: HTTP ${String(response.status)} ${response.statusText}`,
    );
  }
  const caPem = validateCertificatePem(await response.text());
  const rawRoots = await readOsSystemRoots({
    platform: options.platform,
    runner: options.runner,
    readFileText: options.readFileText,
  });
  const normalizedRoots = rawRoots.replaceAll("\r\n", "\n").trim();
  if (
    !normalizedRoots.includes("-----BEGIN CERTIFICATE-----") ||
    !normalizedRoots.includes("-----END CERTIFICATE-----")
  ) {
    throw new Error("The OS system root store returned no valid certificates.");
  }
  const bundlePem = `${normalizedRoots}\n${caPem}`;
  await writeAtomicText(paths.caCert, caPem);
  await writeAtomicText(paths.caBundle, bundlePem);
  const certificateCount = bundlePem.match(PEM_BLOCK_BEGIN_RE)?.length ?? 0;
  return {
    sourceUrl,
    caCertPath: paths.caCert,
    caBundlePath: paths.caBundle,
    certificateCount,
  };
}
