import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  ApprovalRequest,
  ApprovalRisk,
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import { readIrisSecretsEnv } from "#src/config/paths.ts";
import { runFeedsCli, type FeedsFetchFn } from "#src/node/feeds-cli.ts";
import { runMediaCli } from "#src/node/media-cli.ts";
import {
  buildFilteredHostEnvBase,
  spawnAndCapture,
} from "#src/node/spawn-capture.ts";

export type SecretResolver = (itemRef: string) => Promise<string>;

export type SendMessageExecutor = (input: {
  readonly to: string;
  readonly body: string;
  readonly dryRun: boolean;
}) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;

export type DelegateExecutor = (
  req: Extract<BrokerRequest, { action: "delegate_ask" }>,
) => Promise<BrokerResponse>;

export type HostCliExecutor = (
  req: Extract<BrokerRequest, { action: "host_cli" }>,
) => Promise<BrokerResponse>;

export type ApprovalBrokerRequest = Exclude<
  BrokerRequest,
  { action: "delegate_ask" | "host_cli" | "vault_request" }
>;

export type SyncApprovalBrokerRequest = Exclude<
  ApprovalBrokerRequest,
  { action: "obsidian_write" | "send_email" }
>;

/** Strictly allowlisted `toolkit browser` subcommands exposed to sandboxed Iris. */
const ALLOWED_BROWSER_SUBCOMMANDS = new Set([
  "session",
  "sessions",
  "open",
  "tabs",
  "close",
  "nav",
  "navigate",
  "wait",
  "url",
  "html",
  "text",
  "snap",
  "snapshot",
  "capture",
  "click",
  "fill",
  "type",
  "select",
  "press",
  "scroll",
  "screenshot",
  "eval",
  "network",
  "console",
  "errors",
  "frame",
  "emulate",
  "query",
  "fill-secret",
  "tab-state",
  "status",
  "doctor",
  "help",
  "--help",
  "-h",
]);

const OUTPUT_FLAG_NAMES = new Set(["-o", "--out", "--output"]);

export function redactSecret(text: string, secret: string): string {
  if (secret === "") return text;
  return text.replaceAll(secret, "[REDACTED]");
}

async function resolveSafeTargetPath(
  rawPath: string,
  baseDir: string,
): Promise<string> {
  const abs = path.resolve(baseDir, rawPath);
  const parent = path.dirname(abs);
  try {
    const resolvedParent = await realpath(parent);
    return path.join(resolvedParent, path.basename(abs));
  } catch {
    return abs;
  }
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function extractOutputPaths(args: readonly string[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (OUTPUT_FLAG_NAMES.has(token)) {
      const next = args[i + 1];
      if (next !== undefined) paths.push(next);
      i += 1;
      continue;
    }
    for (const prefix of ["--out=", "--output="]) {
      if (token.startsWith(prefix)) {
        paths.push(token.slice(prefix.length));
      }
    }
  }
  return paths;
}

export async function validateHostCliRequest(
  req: Extract<BrokerRequest, { action: "host_cli" }>,
  workspaceDir: string,
): Promise<string | null> {
  if (req.tool === "msgs" && req.args.includes("send")) {
    return "Blocked: sending iMessages requires operator approval via `iris-send`.";
  }
  if (req.tool === "browser") {
    const sub = req.args[0]?.toLowerCase() ?? "";
    if (!ALLOWED_BROWSER_SUBCOMMANDS.has(sub)) {
      return `Blocked: browser subcommand "${sub || "(empty)"}" is not permitted from sandboxed Iris.`;
    }
  }
  const outPaths = extractOutputPaths(req.args);
  if (outPaths.length > 0) {
    const allowedRoots = [
      await resolveSafeTargetPath(workspaceDir, "/"),
      await resolveSafeTargetPath("/tmp", "/"),
      await resolveSafeTargetPath("/private/tmp", "/"),
    ];
    for (const outPath of outPaths) {
      const resolved = await resolveSafeTargetPath(outPath, workspaceDir);
      if (!allowedRoots.some((root) => isInsideRoot(resolved, root))) {
        return `Blocked: output path "${outPath}" must stay inside Iris workspace or /tmp.`;
      }
    }
  }
  return null;
}

export async function defaultSecretResolver(itemRef: string): Promise<string> {
  const res = await spawnAndCapture(["op", "read", itemRef]);
  if (res.exitCode !== 0) {
    throw new Error(
      res.stderr.trim() ||
        `1Password read failed (exit ${String(res.exitCode)})`,
    );
  }
  return res.stdout.trim();
}

const FACET_SECRET_KEYS = ["MCP_FACET_API_KEY", "FACET_URL"] as const;
const HA_SECRET_KEYS = ["HA_URL", "HA_TOKEN"] as const;
const MONARCH_SECRET_KEYS = [
  "MONARCH_EXPORT_S3_ACCESS_KEY_ID",
  "MONARCH_EXPORT_S3_SECRET_ACCESS_KEY",
  "MONARCH_EXPORT_S3_BUCKET",
  "MONARCH_EXPORT_S3_ENDPOINT",
  "MONARCH_EXPORT_S3_REGION",
] as const;

export function irisAppleDataBinaryPath(irisHome: string): string {
  return path.join(
    irisHome,
    "app",
    "AppleData.app",
    "Contents",
    "MacOS",
    "apple-data",
  );
}

export function irisPersonalDataDir(irisHome: string): string {
  return path.join(irisHome, "app", "personal-data");
}

function buildFilteredHostEnv(
  irisHome: string,
  secretEnv: Readonly<Record<string, string>>,
  allowedSecretKeys: readonly string[],
): Record<string, string> {
  const env = buildFilteredHostEnvBase();
  for (const key of allowedSecretKeys) {
    const val = secretEnv[key];
    if (val !== undefined && val !== "") {
      env[key] = val;
    }
  }
  env["IRIS_APPLE_DATA"] = irisAppleDataBinaryPath(irisHome);
  // Never allow sandbox env to override repo-root discovery; pinning cwd to
  // ~/.iris/app (outside any git checkout) makes toolkit fall back cleanly to
  // operator-owned ~/.toolkit/browser/runtime.json (write-denied to sandbox).
  delete env["TOOLKIT_BROWSER_REPO_ROOT"];
  return env;
}

export async function defaultImessageExecutor(
  input: {
    readonly to: string;
    readonly body: string;
    readonly dryRun: boolean;
  },
  irisHome = path.join(os.homedir(), ".iris"),
): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const msgsCli = path.join(irisPersonalDataDir(irisHome), "msgs");
  const args = [msgsCli, "send", input.to, input.body];
  if (input.dryRun) args.push("--dry-run");
  return spawnAndCapture(args, {
    env: buildFilteredHostEnv(irisHome, {}, []),
  });
}

async function resolveToolkitBinary(pinnedAppDir: string): Promise<string> {
  const irisToolkit = path.join(pinnedAppDir, "toolkit");
  return (await Bun.file(irisToolkit).exists())
    ? irisToolkit
    : path.join(os.homedir(), ".local", "bin", "toolkit");
}

async function resolveHostCliInvocation(
  tool: Exclude<
    Extract<BrokerRequest, { action: "host_cli" }>["tool"],
    "feeds" | "media"
  >,
  args: readonly string[],
  pinnedAppDir: string,
  personalDataDir: string,
): Promise<{
  readonly argv: readonly string[];
  readonly allowedSecretKeys: readonly string[];
}> {
  if (
    tool === "browser" ||
    tool === "tracker" ||
    tool === "mc" ||
    tool === "discord"
  ) {
    const toolkitBin = await resolveToolkitBinary(pinnedAppDir);
    return { argv: [toolkitBin, tool, ...args], allowedSecretKeys: [] };
  }
  if (tool === "monarch") {
    const toolkitBin = await resolveToolkitBinary(pinnedAppDir);
    return {
      argv: [toolkitBin, "monarch", ...args],
      allowedSecretKeys: MONARCH_SECRET_KEYS,
    };
  }
  if (tool === "ha") {
    const toolkitBin = await resolveToolkitBinary(pinnedAppDir);
    return {
      argv: [toolkitBin, "ha", ...args],
      allowedSecretKeys: HA_SECRET_KEYS,
    };
  }
  return {
    argv: [path.join(personalDataDir, tool), ...args],
    allowedSecretKeys: tool === "facet" ? FACET_SECRET_KEYS : [],
  };
}

export async function defaultHostCliExecutor(
  req: Extract<BrokerRequest, { action: "host_cli" }>,
  workspaceDir: string,
  options: {
    readonly irisHome?: string;
    readonly secretsDir?: string;
    readonly fetchFn?: FeedsFetchFn;
  } = {},
): Promise<BrokerResponse> {
  const blockedReason = await validateHostCliRequest(req, workspaceDir);
  if (blockedReason !== null) {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: `${blockedReason}\n`,
      error: blockedReason,
    };
  }

  const irisHome = options.irisHome ?? path.join(os.homedir(), ".iris");
  const secretsDir = options.secretsDir ?? path.join(irisHome, "secrets");
  if (req.tool === "feeds") {
    return runFeedsCli(
      req.args,
      options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn },
    );
  }
  if (req.tool === "media") {
    return runMediaCli(req.args, {
      secretsDir,
      ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
    });
  }
  const pinnedAppDir = path.join(irisHome, "app");
  const personalDataDir = irisPersonalDataDir(irisHome);
  const { argv, allowedSecretKeys } = await resolveHostCliInvocation(
    req.tool,
    req.args,
    pinnedAppDir,
    personalDataDir,
  );
  const secretEnv =
    allowedSecretKeys.length > 0 ? await readIrisSecretsEnv(secretsDir) : {};
  const env = buildFilteredHostEnv(irisHome, secretEnv, allowedSecretKeys);
  // Never trust `req.cwd` from the sandbox; always run host CLIs from pinnedAppDir
  // (or workspaceDir for non-browser CLIs that only read/write workspace files).
  const safeCwd = req.tool === "browser" ? pinnedAppDir : workspaceDir;
  const execOut = await spawnAndCapture(argv, { cwd: safeCwd, env });
  return {
    ok: execOut.exitCode === 0,
    exitCode: execOut.exitCode,
    stdout: execOut.stdout,
    stderr: execOut.stderr,
  };
}

export function buildRequestDescriptor(req: SyncApprovalBrokerRequest): {
  readonly kind: ApprovalRequest["kind"];
  readonly scopeKey: string;
  readonly summary: string;
  readonly risk: ApprovalRisk;
  readonly details: Record<string, unknown>;
} {
  if (req.action === "credential_exec") {
    const cmdHead = req.command[0] ?? "cmd";
    return {
      kind: "credential_exec",
      scopeKey: `${req.itemRef}:${cmdHead}`,
      summary: `Inject 1Password item ${req.itemRef} as ${req.envVar} into ${cmdHead}`,
      risk: "high",
      details: {
        itemRef: req.itemRef,
        envVar: req.envVar,
        command: req.command,
        commandLine: req.command.join(" "),
        ...(req.cwd === undefined ? {} : { cwd: req.cwd }),
      },
    };
  }

  const risk: ApprovalRisk = req.dryRun ? "low" : "high";
  return {
    kind: "send_imessage",
    scopeKey: `imessage:${req.to}`,
    summary: req.dryRun
      ? `Dry-run iMessage to ${req.to}`
      : `Send iMessage to ${req.to}`,
    risk,
    details: {
      to: req.to,
      body: req.body,
      bodyPreview: req.body.slice(0, 2000),
      truncated: req.body.length > 2000,
      dryRun: req.dryRun,
    },
  };
}
