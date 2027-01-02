// Argument parsing, headless launch argument builders, Windows DPAPI secret
// reading, and worktree request field helpers for detached Herdr workers.
import { readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";

const RESERVED_WORKER_ARGS = new Set(["--help", "--status", "--request-env"]);

export type ParsedWorkerCliAction =
  | { readonly kind: "status" }
  | {
      readonly kind: "run";
      readonly payload: string;
      readonly json: boolean;
    }
  | { readonly kind: "missing_env_json"; readonly error: string }
  | { readonly kind: "usage" };

export function parseWorkerCliArgs(params: {
  readonly argv: readonly string[];
  readonly requestVariable: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): ParsedWorkerCliAction {
  const [first] = params.argv;
  if (first === "--status" && params.argv.length === 1) {
    return { kind: "status" };
  }
  const jsonCount = params.argv.filter((arg) => arg === "--json").length;
  const json = jsonCount === 1;
  const rest = params.argv.filter((arg) => arg !== "--json");
  if (jsonCount <= 1 && rest.length === 1 && rest[0] === "--request-env") {
    const envPayload = params.env[params.requestVariable];
    if (envPayload !== undefined) {
      return { kind: "run", payload: envPayload, json };
    }
    if (json) {
      return {
        kind: "missing_env_json",
        error: `${params.requestVariable} is not set.`,
      };
    }
  }
  if (
    jsonCount > 1 ||
    rest.length !== 1 ||
    rest[0] === undefined ||
    RESERVED_WORKER_ARGS.has(rest[0])
  ) {
    return { kind: "usage" };
  }
  return { kind: "run", payload: rest[0], json };
}

function sanitizeSegment(segment: string): string {
  return segment.trim().replaceAll(/[^\w.-]/g, "_");
}

function firstErrorLine(text: string, fallback: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line === "" ? fallback : line;
}

function errnoCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  return typeof error.code === "string" ? error.code : null;
}

export async function readWindowsDpapiSecret(
  service: string,
): Promise<string | null> {
  const localAppData = Bun.env["LOCALAPPDATA"];
  const base =
    localAppData === undefined || localAppData === ""
      ? path.join(homedir(), "AppData", "Local")
      : localAppData;
  const envUser = Bun.env["USERNAME"];
  const account =
    envUser === undefined || envUser === "" ? userInfo().username : envUser;
  const filePath = path.join(
    base,
    "toolkit",
    "secrets",
    sanitizeSegment(service),
    `${sanitizeSegment(account)}.dpapi`,
  );
  let rawEncoded: string;
  try {
    rawEncoded = await readFile(filePath, "utf8");
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null;
    throw error;
  }
  const encoded = rawEncoded.trim();
  if (encoded === "") return null;
  const script =
    "Add-Type -AssemblyName System.Security; " +
    "$utf8 = [System.Text.UTF8Encoding]::new($false); " +
    "[Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; " +
    "$raw = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
    "$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::Out.Write($utf8.GetString($dec))";
  const child = Bun.spawn(
    [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
    ],
    {
      stdin: new TextEncoder().encode(encoded),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `Windows DPAPI: ${firstErrorLine(stderr, "failed to decrypt workstation secret")}`,
    );
  }
  const value = stdout.trim();
  return value === "" ? null : value;
}

function nonEmptyStrings(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    out.push(item);
  }
  return out;
}

function extraLabelEntries(
  value: unknown,
): readonly (readonly [string, string])[] {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return [];
  const out: (readonly [string, string])[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (
      typeof v === "string" &&
      v.trim() !== "" &&
      k.trim() !== "" &&
      !k.includes("=")
    ) {
      out.push([k, v]);
    }
  }
  return out;
}

export function buildHeadlessSpaceArgs(
  args: Record<string, unknown>,
  labels?: Readonly<Record<string, string>>,
): string[] | null {
  const { folder, machine, name, argv, task } = args;
  if (typeof folder !== "string" || folder === "") return null;
  const command = nonEmptyStrings(argv);
  if (command === null) return null;
  const mergedLabels = new Map<string, string>();
  if (typeof name === "string" && name !== "") {
    mergedLabels.set("agent.task", name);
  }
  for (const [k, v] of extraLabelEntries(args["labels"])) {
    mergedLabels.set(k, v);
  }
  for (const [k, v] of extraLabelEntries(labels)) {
    mergedLabels.set(k, v);
  }
  const labelFlags = [...mergedLabels.entries()].flatMap(([k, v]) => [
    "--label",
    `${k}=${v}`,
  ]);
  return [
    "run",
    "--bg",
    "--json",
    "--keep",
    "--no-parent",
    "--outlive-parent",
    "--cwd",
    folder,
    ...(typeof machine === "string" && machine !== "" ? ["--on", machine] : []),
    ...labelFlags,
    "--",
    ...command,
    ...(typeof task === "string" ? [task] : []),
  ];
}

export type WorktreeChoice = {
  readonly mode: string | null;
  readonly model: string | null;
  readonly effort: string | null;
};

const RETRY_ID_PATTERN = /^[\w-]{1,80}$/;

function optionalFieldText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`Request ${field} must be a non-empty string.`);
  return value;
}

export function optionalWorktreeChoice(
  value: unknown,
): WorktreeChoice | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Request choice must be a JSON object.");
  const c = new Map<string, unknown>(Object.entries(value));
  return {
    mode: optionalFieldText(c.get("mode"), "choice.mode"),
    model: optionalFieldText(c.get("model"), "choice.model"),
    effort: optionalFieldText(c.get("effort"), "choice.effort"),
  };
}

export function optionalWorktreeRetryId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !RETRY_ID_PATTERN.test(value)
  )
    throw new TypeError("Request retryId must be a safe identifier.");
  return value;
}
