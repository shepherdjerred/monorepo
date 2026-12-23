/**
 * `toolkit flags`: the Flags management API through its typed tRPC client.
 * Results are typed by the server's router, so no response schema is
 * repeated here; only the reviewed apply file is parsed.
 */
import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import { z } from "zod";
import { FlagsValueSchema } from "@shepherdjerred/feature-flags/flags-wire.ts";
import type { AppRouter } from "@shepherdjerred/flags/trpc-contract.ts";
import { runFlagsExceptions } from "./exceptions.ts";

export const DEFAULT_FLAGS_URL = "https://flags.tailnet-1a49.ts.net";

/**
 * Advisory audit label sent with machine-token requests so Flags can tell
 * toolkit writes apart from other `FLAGS_MACHINE_TOKEN` callers.
 */
const FLAGS_ACTOR_HEADER = "X-Flags-Actor";
const FLAGS_ACTOR = "toolkit";
const TIMEOUT_MS = 30_000;

const ApplyFileSchema = z.object({
  deployment: z.string().min(1),
  expectedRevision: z.number().int().nonnegative(),
  flags: z.array(FlagsValueSchema).min(1),
});

/** What `list` prints about a flag. */
type ListedFlag =
  | {
      readonly type: "boolean";
      readonly default: boolean;
      readonly rollouts: readonly unknown[];
    }
  | { readonly type: "variant"; readonly value: string };

export type FlagsIo = {
  readonly fetch: (input: URL, init?: RequestInit) => Promise<Response>;
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly readFile: (path: string) => Promise<string>;
  readonly baseUrl: string;
  readonly token: string | undefined;
};

/** Rejects a URL that would carry a credential in the request line. */
export function flagsBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error("flags URL must not include credentials");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("flags URL must be http or https");
  }
  return url.origin;
}

/**
 * The management client. A machine caller sends the brokered token and the
 * toolkit actor label; a human sends neither and is named by the tailnet
 * ingress, with the service origin a write must carry.
 */
function flagsApi(io: FlagsIo) {
  const origin = new URL(io.baseUrl).origin;
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${origin}/trpc`,
        headers: () =>
          io.token === undefined
            ? { origin }
            : {
                origin,
                authorization: `Bearer ${io.token}`,
                [FLAGS_ACTOR_HEADER]: FLAGS_ACTOR,
              },
        fetch: async (target: string | URL | Request, init) => {
          const response = await io.fetch(
            new URL(target instanceof Request ? target.url : target.toString()),
            {
              ...(init?.method === undefined ? {} : { method: init.method }),
              ...(init?.headers === undefined
                ? {}
                : { headers: new Headers(init.headers) }),
              ...(typeof init?.body === "string" ? { body: init.body } : {}),
              signal: AbortSignal.timeout(TIMEOUT_MS),
            },
          );
          return {
            status: response.status,
            ok: response.ok,
            headers: response.headers,
            json: (): Promise<unknown> => response.json(),
            text: () => response.text(),
            body: null,
          };
        },
      }),
    ],
  });
}

type FlagsApi = ReturnType<typeof flagsApi>;

function deploymentId(id: string): string {
  const slash = id.indexOf("/");
  if (slash <= 0 || slash !== id.lastIndexOf("/") || slash === id.length - 1) {
    throw new Error(`deployment id must be catalog/stage, got ${id}`);
  }
  return id;
}

function presence(flag: ListedFlag): string {
  if (flag.type === "variant") return flag.value;
  if (flag.rollouts.length > 0) return "targeted";
  return flag.default ? "on" : "off";
}

const HttpStatusSchema = z.object({ httpStatus: z.number() });

/** `flags <status>: {"error":…}` for a refused call; rethrows anything else. */
function refused(io: FlagsIo, error: unknown): number {
  if (!(error instanceof TRPCClientError)) throw error;
  const data: unknown = error.data;
  const status = HttpStatusSchema.safeParse(data).data?.httpStatus;
  io.stderr(
    `flags ${status === undefined ? "error" : String(status)}: ${JSON.stringify({ error: error.message })}`,
  );
  return 1;
}

export type FlagsOptions = {
  readonly json: boolean;
  readonly file: string | undefined;
  readonly status?: string | undefined;
  readonly deployment?: string | undefined;
  readonly overdue?: boolean | undefined;
  readonly now?: (() => Date) | undefined;
};

async function dispatchFlagsCommand(
  args: readonly string[],
  api: FlagsApi,
  io: FlagsIo,
  options: FlagsOptions,
): Promise<number> {
  const [command, ...rest] = args;
  const { json } = options;
  switch (command) {
    case "deployments":
      return await deployments(api, io, json, rest);
    case "list":
      return await list(api, io, json, rest);
    case "get":
      return await get(api, io, json, rest);
    case "apply":
      if (options.file === undefined || rest.length > 0) {
        usage(io);
        return 1;
      }
      return await applyFlagsFile(api, io, options.file, json);
    case "diff":
      return await diff(api, io, json, rest);
    case "exceptions":
    case "review":
      return await runFlagsExceptions({
        query: () => api.exceptions.query(),
        stdout: io.stdout,
        printUsage: () => {
          usage(io);
        },
        validateDeployment: deploymentId,
        rest,
        json,
        status: options.status,
        deployment: options.deployment,
        overdue: options.overdue,
        now: options.now,
        defaultToProductReview: command === "review",
      });
    case undefined:
    case "--help":
    case "-h":
      usage(io);
      return command === undefined ? 1 : 0;
    default:
      io.stderr(`Unknown flags command: ${command}`);
      usage(io);
      return 1;
  }
}

export async function runFlags(
  args: readonly string[],
  io: FlagsIo,
  options: FlagsOptions,
): Promise<number> {
  const api = flagsApi(io);
  try {
    return await dispatchFlagsCommand(args, api, io, options);
  } catch (error) {
    if (error instanceof TRPCClientError) return refused(io, error);
    io.stderr(error instanceof Error ? error.message : "flags command failed");
    return 1;
  }
}

function usage(io: FlagsIo): void {
  io.stderr(`Usage:
  toolkit flags deployments [--json]
  toolkit flags list <deployment> [--json]
  toolkit flags get <deployment> <flag> [--json]
  toolkit flags apply --file <reviewed-json> [--json] [--machine]
  toolkit flags diff [--json]
  toolkit flags exceptions [--status <status>] [--deployment <id>] [--overdue] [--json]
  toolkit flags review [--status <status>] [--deployment <id>] [--overdue] [--json]`);
}

async function deployments(
  api: FlagsApi,
  io: FlagsIo,
  json: boolean,
  rest: readonly string[],
): Promise<number> {
  if (rest.length > 0) {
    usage(io);
    return 1;
  }
  const listed = await api.deployments.list.query();
  if (json) {
    io.stdout(JSON.stringify({ deployments: listed }));
    return 0;
  }
  for (const deployment of listed) {
    io.stdout(
      `${deployment.id}\trevision ${String(deployment.revision)}\t${String(deployment.flagCount)} flags`,
    );
  }
  return 0;
}

async function list(
  api: FlagsApi,
  io: FlagsIo,
  json: boolean,
  rest: readonly string[],
): Promise<number> {
  const id = rest[0];
  if (id === undefined || rest.length !== 1) {
    usage(io);
    return 1;
  }
  const document = await api.deployments.get.query({
    deployment: deploymentId(id),
  });
  if (json) {
    io.stdout(JSON.stringify(document));
    return 0;
  }
  for (const flag of document.flags) {
    io.stdout(`${flag.key}\t${flag.type}\t${presence(flag)}`);
  }
  return 0;
}

async function get(
  api: FlagsApi,
  io: FlagsIo,
  json: boolean,
  rest: readonly string[],
): Promise<number> {
  const id = rest[0];
  const key = rest[1];
  if (id === undefined || key === undefined || rest.length !== 2) {
    usage(io);
    return 1;
  }
  const found = await api.flags.get.query({
    deployment: deploymentId(id),
    key,
  });
  io.stdout(json ? JSON.stringify(found) : JSON.stringify(found, null, 2));
  return 0;
}

async function diff(
  api: FlagsApi,
  io: FlagsIo,
  json: boolean,
  rest: readonly string[],
): Promise<number> {
  if (rest.length > 0) {
    usage(io);
    return 1;
  }
  const report = await api.diff.query();
  if (json) io.stdout(JSON.stringify(report));
  const dirty = report.deployments.filter(
    (deployment) =>
      deployment.missing.length > 0 ||
      deployment.extra.length > 0 ||
      deployment.drift.length > 0 ||
      deployment.invalid.length > 0,
  );
  if (!json) {
    for (const deployment of dirty) printDirtyDeployment(io, deployment);
    if (dirty.length === 0) io.stdout("diff empty");
  }
  return dirty.length === 0 ? 0 : 1;
}

type DriftedDeployment = {
  readonly id: string;
  readonly missing: readonly unknown[];
  readonly extra: readonly string[];
  readonly drift: readonly { readonly key: string }[];
  readonly invalid: readonly {
    readonly key: string;
    readonly issues: readonly {
      readonly path: string;
      readonly message: string;
    }[];
  }[];
};

function printDirtyDeployment(
  io: FlagsIo,
  deployment: DriftedDeployment,
): void {
  const drift = deployment.drift.map((flag) => flag.key).join(",");
  const invalid = deployment.invalid.map((flag) => flag.key).join(",");
  io.stdout(
    `${deployment.id}\tmissing ${String(deployment.missing.length)}\textra ${String(deployment.extra.length)}\tdrift ${drift}\tinvalid ${invalid}`,
  );
  for (const entry of deployment.invalid) {
    for (const issue of entry.issues) {
      io.stdout(`  ${formatIssue({ key: entry.key, ...issue })}`);
    }
  }
}

function formatIssue(issue: {
  readonly key: string;
  readonly path: string;
  readonly message: string;
}): string {
  return issue.path === ""
    ? `${issue.key}: ${issue.message}`
    : `${issue.key} ${issue.path}: ${issue.message}`;
}

async function applyFlagsFile(
  api: FlagsApi,
  io: FlagsIo,
  file: string,
  json: boolean,
): Promise<number> {
  const parsed = ApplyFileSchema.parse(JSON.parse(await io.readFile(file)));
  const outcome = await api.deployments.applyFlags.mutate({
    deployment: deploymentId(parsed.deployment),
    expectedRevision: parsed.expectedRevision,
    flags: parsed.flags,
  });
  switch (outcome.kind) {
    case "saved": {
      io.stdout(
        json
          ? JSON.stringify({ revision: outcome.revision })
          : `revised to ${String(outcome.revision)}`,
      );
      return 0;
    }
    case "conflict": {
      if (json) {
        io.stdout(
          JSON.stringify({
            error: "revision conflict",
            revision: outcome.revision,
            flags: outcome.flags,
          }),
        );
      } else {
        io.stderr(`revision conflict at ${String(outcome.revision)}`);
      }
      return 2;
    }
    case "invalid": {
      printInvalidValues(io, json, outcome.issues);
      return 1;
    }
  }
}

function printInvalidValues(
  io: FlagsIo,
  json: boolean,
  issues: readonly {
    readonly key: string;
    readonly path: string;
    readonly message: string;
  }[],
): void {
  if (json) {
    io.stdout(JSON.stringify({ error: "invalid flag values", issues }));
    return;
  }
  io.stderr("invalid flag values; nothing was written:");
  for (const issue of issues) io.stderr(`  ${formatIssue(issue)}`);
}
