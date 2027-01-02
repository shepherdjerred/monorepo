// Register a headless `hc run` terminal as a real Herdr space in `herdr-core`'s
// `herdr-app` document (`doc.get` / `doc.set` over `hc connect` JSON-RPC) so
// connected `Herdr.app` clients receive it live without needing a local GUI.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  captureWorkerCommand,
  describeWorkerError,
  firstErrorLine,
  headlessSpaceArgs,
  parseHcRunAddress,
} from "./herdr_worker_cli.ts";

const HERDR_APP_DOC = "herdr-app";
const DEFAULT_MAX_ATTEMPTS = 5;

const RpcResponseSchema = z.object({
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

export type HeadlessSpaceIds = {
  readonly spaceId: string;
  readonly tabId: string;
  readonly paneId: string;
};

type HerdrPaneNode = {
  readonly id: string;
  readonly type: "block";
  readonly content: { readonly terminal: string };
};

type HerdrTabDoc = {
  readonly id: string;
  readonly name: string;
  readonly root: {
    readonly id: string;
    readonly type: "row";
    readonly children: readonly HerdrPaneNode[];
  };
};

type HerdrSpaceDoc = {
  readonly folder: string;
  readonly id: string;
  readonly name: string;
  readonly tabs: readonly HerdrTabDoc[];
};

export class HcRpcError extends Error {
  readonly kind: string | null;

  constructor(message: string, kind: string | null = null) {
    super(message);
    this.name = "HcRpcError";
    this.kind = kind;
  }
}

export type HcRpcClient = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

function objectMap(value: unknown): Map<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return new Map<string, unknown>(Object.entries(value));
}

function randomHex16(): string {
  return randomBytes(16).toString("hex");
}

export function createHeadlessSpaceIds(): HeadlessSpaceIds {
  return {
    spaceId: `sp${randomHex16()}`,
    tabId: `tb${randomHex16()}`,
    paneId: `p${randomHex16()}`,
  };
}

/** Strip a leading `<machine>/` prefix so the doc stores the machine-local terminal ID. */
function localTerminalId(address: string): string {
  const slash = address.lastIndexOf("/");
  return slash === -1 ? address : address.slice(slash + 1);
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function folderBasename(folder: string): string {
  const parts = folder.split(/[/\\]/).filter((part) => part.length > 0);
  return parts.at(-1) ?? folder;
}

function headlessWhereLabel(args: {
  readonly folder: string;
  readonly name?: string | null | undefined;
  readonly tab?: string | null | undefined;
}): string {
  const spaceLabel = nonEmptyText(args.name) ?? folderBasename(args.folder);
  const tabLabel = nonEmptyText(args.tab) ?? "1";
  return `${spaceLabel} / ${tabLabel}`;
}

export function headlessSpaceLabels(
  ids: HeadlessSpaceIds,
  args: {
    readonly folder: string;
    readonly name?: string | null | undefined;
    readonly tab?: string | null | undefined;
  },
): Record<string, string> {
  return {
    "herdr.space": ids.spaceId,
    "herdr.tab": ids.tabId,
    where: headlessWhereLabel(args),
  };
}

export function buildHeadlessSpaceEntry(params: {
  readonly ids: HeadlessSpaceIds;
  readonly folder: string;
  readonly name?: string | null | undefined;
  readonly tab?: string | null | undefined;
  readonly terminal: string;
}): HerdrSpaceDoc {
  const terminal = localTerminalId(params.terminal);
  return {
    folder: params.folder,
    id: params.ids.spaceId,
    name: nonEmptyText(params.name) ?? "",
    tabs: [
      {
        id: params.ids.tabId,
        name: nonEmptyText(params.tab) ?? "",
        root: {
          children: [
            {
              content: { terminal },
              id: params.ids.paneId,
              type: "block",
            },
          ],
          id: params.ids.tabId,
          type: "row",
        },
      },
    ],
  };
}

function nodeContainsTerminal(node: unknown, terminalId: string): boolean {
  const map = objectMap(node);
  if (map === null) return false;
  const content = objectMap(map.get("content"));
  if (content?.get("terminal") === terminalId) return true;
  const children = map.get("children");
  if (Array.isArray(children)) {
    return children.some((child) => nodeContainsTerminal(child, terminalId));
  }
  return false;
}

function spaceDocContainsTerminal(doc: unknown, terminalId: string): boolean {
  const spaces = objectMap(doc)?.get("spaces");
  if (!Array.isArray(spaces)) return false;
  for (const space of spaces) {
    const tabs = objectMap(space)?.get("tabs");
    if (!Array.isArray(tabs)) continue;
    for (const tab of tabs) {
      if (nodeContainsTerminal(objectMap(tab)?.get("root"), terminalId)) {
        return true;
      }
    }
  }
  return false;
}

function appendSpaceToDoc(
  current: unknown,
  space: HerdrSpaceDoc,
): Record<string, unknown> {
  if (current === null || current === undefined) {
    return { spaces: [space] };
  }
  const map = objectMap(current);
  if (map === null) {
    throw new TypeError("herdr-app doc must be a JSON object or null.");
  }
  const rawSpaces = map.get("spaces");
  if (rawSpaces !== undefined && !Array.isArray(rawSpaces)) {
    throw new TypeError("herdr-app doc spaces must be an array.");
  }
  const base: Record<string, unknown> = Object.fromEntries(map.entries());
  const existing: unknown[] = rawSpaces ?? [];
  return {
    ...base,
    spaces: [...existing, space],
  };
}

function parseVersion(map: Map<string, unknown>, op: string): number {
  const version = map.get("version");
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0)
    throw new TypeError(`${op} returned an invalid version.`);
  return version;
}

function parseDocGetResult(raw: unknown): { value: unknown; version: number } {
  const map = objectMap(raw);
  if (map === null)
    throw new TypeError("doc.get returned a non-object result.");
  return {
    value: map.get("value") ?? null,
    version: parseVersion(map, "doc.get"),
  };
}

function parseDocSetResult(raw: unknown): { version: number } {
  const map = objectMap(raw);
  if (map === null)
    throw new TypeError("doc.set returned a non-object result.");
  return { version: parseVersion(map, "doc.set") };
}

function extractRpcError(error: unknown): HcRpcError {
  const map = objectMap(error);
  if (map === null) return new HcRpcError(String(error));
  const data = objectMap(map.get("data"));
  const rawKind = data?.get("kind");
  const kind = typeof rawKind === "string" ? rawKind : null;
  const rawMessage = map.get("message");
  const message =
    typeof rawMessage === "string" && rawMessage.trim() !== ""
      ? rawMessage
      : (kind ?? "hc RPC error");
  return new HcRpcError(message, kind);
}

/** Run one JSON-RPC 2.0 call over `hc connect` stdin/stdout. */
function createHcConnectRpc(hcPath: string): HcRpcClient {
  return async (method, params) => {
    const request = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`;
    const child = Bun.spawn([hcPath, "connect"], {
      stdin: new TextEncoder().encode(request),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const line = stdout
      .split("\n")
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0);
    if (line === undefined) {
      const trimmedErr = stderr.trim();
      throw new HcRpcError(
        trimmedErr === "" ? `hc connect exited ${String(code)}` : trimmedErr,
      );
    }
    const parsed = RpcResponseSchema.parse(JSON.parse(line));
    if (parsed.error !== undefined) {
      throw extractRpcError(parsed.error);
    }
    return parsed.result;
  };
}

export async function registerHeadlessSpace(params: {
  readonly rpc?: HcRpcClient;
  readonly hcPath?: string;
  readonly machine?: string | null | undefined;
  readonly ids: HeadlessSpaceIds;
  readonly folder: string;
  readonly name?: string | null | undefined;
  readonly tab?: string | null | undefined;
  readonly terminal: string;
  readonly maxAttempts?: number;
}): Promise<{
  readonly spaceId: string;
  readonly version: number;
  readonly added: boolean;
}> {
  const rpc = params.rpc ?? createHcConnectRpc(params.hcPath ?? "hc");
  const maxAttempts = params.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const on = nonEmptyText(params.machine);
  const target = on === null ? {} : { on };
  const terminalId = localTerminalId(params.terminal);
  const entry = buildHeadlessSpaceEntry({
    ids: params.ids,
    folder: params.folder,
    name: params.name,
    tab: params.tab,
    terminal: terminalId,
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const current = parseDocGetResult(
      await rpc("doc.get", { name: HERDR_APP_DOC, ...target }),
    );
    if (spaceDocContainsTerminal(current.value, terminalId)) {
      return {
        spaceId: params.ids.spaceId,
        version: current.version,
        added: false,
      };
    }
    const nextValue = appendSpaceToDoc(current.value, entry);
    try {
      const written = parseDocSetResult(
        await rpc("doc.set", {
          name: HERDR_APP_DOC,
          ...target,
          value: nextValue,
          version: current.version,
        }),
      );
      return {
        spaceId: params.ids.spaceId,
        version: written.version,
        added: true,
      };
    } catch (error) {
      if (
        error instanceof HcRpcError &&
        error.kind === "conflict" &&
        attempt < maxAttempts
      ) {
        continue;
      }
      throw error;
    }
  }
  throw new HcRpcError(
    `herdr-app doc conflict after ${String(maxAttempts)} attempts`,
    "conflict",
  );
}

export async function launchHeadlessSpace(params: {
  readonly hcPath: string;
  readonly logTag: string;
  readonly args: Record<string, unknown>;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly herdrError: string;
}): Promise<{ readonly address: string; readonly spaceId: string | null }> {
  const { hcPath, logTag, args, labels, herdrError } = params;
  const folder = typeof args["folder"] === "string" ? args["folder"] : "";
  const name = typeof args["name"] === "string" ? args["name"] : null;
  const tab = typeof args["tab"] === "string" ? args["tab"] : null;
  const machine =
    typeof args["machine"] === "string" && args["machine"] !== ""
      ? args["machine"]
      : null;
  const ids = createHeadlessSpaceIds();
  const mergedLabels =
    folder === ""
      ? labels
      : { ...headlessSpaceLabels(ids, { folder, name, tab }), ...labels };
  const hcArgs = headlessSpaceArgs(args, mergedLabels);
  if (hcArgs === null) {
    throw new Error(`Herdr didn't open the space: ${herdrError}`);
  }
  const fallback = await captureWorkerCommand([hcPath, ...hcArgs]);
  if (fallback.code !== 0) {
    throw new Error(
      `Herdr didn't open the space (${herdrError}) and hc run failed: ${firstErrorLine(fallback.stderr || fallback.stdout, "no output")}`,
    );
  }
  const address = parseHcRunAddress(fallback.stdout);
  try {
    await registerHeadlessSpace({
      hcPath,
      machine,
      ids,
      folder,
      name,
      tab,
      terminal: address,
    });
    return { address, spaceId: ids.spaceId };
  } catch (error) {
    process.stderr.write(
      `${logTag}: warning: terminal ${address} started, but herdr-app space registration failed: ${describeWorkerError(error)}\n`,
    );
    return { address, spaceId: null };
  }
}
