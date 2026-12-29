import { parseArgs } from "node:util";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  createTRPCUntypedClient,
  httpLink,
  TRPCClientError,
  type getFetch,
} from "@trpc/client";
import { z } from "zod";

const LinkKindSchema = z.enum([
  "manual",
  "ingress",
  "site",
  "alias",
  "shortcut",
]);
const LinkSchema = z.looseObject({
  kind: LinkKindSchema,
  short: z.string(),
  targetUrl: z.string(),
  clicks: z.number().int().nonnegative().optional(),
  createdBy: z.string().optional(),
  detail: z.string().optional(),
  lastClickedAt: z.string().nullish(),
  updatedAt: z.string().optional(),
  shadows: z
    .looseObject({
      kind: z.string(),
      targetUrl: z.string(),
      detail: z.string().optional(),
    })
    .optional(),
});
type LinkRecord = z.infer<typeof LinkSchema>;

const DirectorySchema = z.looseObject({
  links: z.array(LinkSchema),
  writesEnabled: z.boolean(),
  dynamicAliasesEnabled: z.boolean(),
  viewer: z.looseObject({
    login: z.string().nullable(),
    displayName: z.string().nullable(),
  }),
  shortcuts: z.array(
    z.looseObject({
      pattern: z.string(),
      exampleShort: z.string(),
      exampleTargetUrl: z.string(),
      description: z.string(),
    }),
  ),
});

const DeletedSchema = z.object({ deleted: z.literal(true) });
const ErrorStatusSchema = z.object({ httpStatus: z.number().optional() });

const HELP_TEXT = `toolkit golink list [--kind <manual|ingress|site|alias|shortcut>] [--q <text>] [--url <url>] [--json]
toolkit golink get <short> [--url <url>] [--json]
toolkit golink upsert <short> <target> [--url <url>] [--json]
toolkit golink delete <short> [--url <url>] [--json]

Environment: GOLINK_URL (defaults to https://go.tailnet-1a49.ts.net)`;

const BASE_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

const golinkFetch: ReturnType<typeof getFetch> = async (
  input: string | URL | Request,
  init,
) => {
  const res = await fetch(input, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  return {
    body: null,
    headers: res.headers,
    json: (): Promise<unknown> => res.json(),
    ok: res.ok,
    status: res.status,
    text: () => res.text(),
  };
};

function createGolinkClient(urlOverride?: string) {
  const base = z
    .url()
    .parse(urlOverride ?? Bun.env["GOLINK_URL"] ?? APP_HOSTS.golink)
    .replace(/\/$/u, "");
  return createTRPCUntypedClient({
    links: [httpLink({ url: `${base}/trpc`, fetch: golinkFetch })],
  });
}

async function invokeGolink<T>(
  op: () => Promise<unknown>,
  parser: z.ZodType<T>,
): Promise<T> {
  try {
    return parser.parse(await op());
  } catch (error) {
    if (!(error instanceof TRPCClientError)) throw error;
    const parsed = ErrorStatusSchema.safeParse(error.data);
    const label =
      parsed.success && parsed.data.httpStatus !== undefined
        ? String(parsed.data.httpStatus)
        : error.message;
    throw new Error(`Golink API returned ${label}: ${error.message}`, {
      cause: error,
    });
  }
}

function printLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

function formatLink(link: LinkRecord, verbose = false): void {
  const clicks =
    link.clicks === undefined ? "" : ` clicks=${String(link.clicks)}`;
  printLine(`go/${link.short} -> ${link.targetUrl} [${link.kind}]${clicks}`);
  if (link.detail !== undefined && link.detail !== "")
    printLine(`  detail=${link.detail}`);
  if (link.shadows)
    printLine(`  shadows=${link.shadows.kind} (${link.shadows.targetUrl})`);
  if (!verbose) return;
  if (link.createdBy !== undefined) printLine(`  createdBy=${link.createdBy}`);
  if (link.updatedAt !== undefined) printLine(`  updatedAt=${link.updatedAt}`);
  if (link.lastClickedAt !== undefined && link.lastClickedAt !== null)
    printLine(`  lastClickedAt=${link.lastClickedAt}`);
}

function parsePositionalArgs(args: string[], count: number, usage: string) {
  const { values, positionals } = parseArgs({
    args,
    options: BASE_OPTIONS,
    allowPositionals: true,
  });
  if (values.help) {
    printLine(HELP_TEXT);
    return null;
  }
  if (positionals.length !== count) throw new Error(`Usage: ${usage}`);
  return { positionals, json: values.json, url: values.url };
}

async function runList(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      kind: { type: "string" },
      q: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    printLine(HELP_TEXT);
    return;
  }
  const kind =
    values.kind === undefined ? undefined : LinkKindSchema.parse(values.kind);
  const needle = values.q?.trim().toLowerCase();
  const directory = await invokeGolink(
    () => createGolinkClient(values.url).query("links.list"),
    DirectorySchema,
  );
  const filtered = directory.links.filter((link) => {
    if (kind !== undefined && link.kind !== kind) return false;
    if (needle !== undefined && needle !== "") {
      const hay =
        `${link.short} ${link.targetUrl} ${link.detail ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
  if (values.json)
    printLine(JSON.stringify({ ...directory, links: filtered }, null, 2));
  else if (filtered.length === 0) printLine("No links matched.");
  else for (const link of filtered) formatLink(link);
}

async function runGet(args: string[]): Promise<void> {
  const parsed = parsePositionalArgs(
    args,
    1,
    "toolkit golink get <short> [--url <url>] [--json]",
  );
  if (parsed === null) return;
  const short = (parsed.positionals[0] ?? "").trim().toLowerCase();
  const directory = await invokeGolink(
    () => createGolinkClient(parsed.url).query("links.list"),
    DirectorySchema,
  );
  const match = directory.links.find((link) => link.short === short);
  if (match === undefined) throw new Error(`Golink "${short}" not found.`);
  if (parsed.json) printLine(JSON.stringify(match, null, 2));
  else formatLink(match, true);
}

async function runUpsert(args: string[]): Promise<void> {
  const parsed = parsePositionalArgs(
    args,
    2,
    "toolkit golink upsert <short> <target> [--url <url>] [--json]",
  );
  if (parsed === null) return;
  const [short = "", targetUrl = ""] = parsed.positionals;
  const saved = await invokeGolink(
    () =>
      createGolinkClient(parsed.url).mutation("links.upsert", {
        short,
        targetUrl,
      }),
    LinkSchema,
  );
  if (parsed.json) printLine(JSON.stringify(saved, null, 2));
  else {
    printLine(`Saved go/${saved.short} -> ${saved.targetUrl}`);
    if (saved.shadows)
      printLine(`  shadows=${saved.shadows.kind} (${saved.shadows.targetUrl})`);
  }
}

async function runDelete(args: string[]): Promise<void> {
  const parsed = parsePositionalArgs(
    args,
    1,
    "toolkit golink delete <short> [--url <url>] [--json]",
  );
  if (parsed === null) return;
  const short = (parsed.positionals[0] ?? "").trim().toLowerCase();
  const result = await invokeGolink(
    () => createGolinkClient(parsed.url).mutation("links.delete", { short }),
    DeletedSchema,
  );
  if (parsed.json) printLine(JSON.stringify(result, null, 2));
  else printLine(`Deleted go/${short}`);
}

export async function handleGolinkCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (
    subcommand === undefined ||
    subcommand === "" ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help"
  ) {
    printLine(HELP_TEXT);
    return;
  }
  switch (subcommand) {
    case "list":
      return runList(args);
    case "get":
      return runGet(args);
    case "upsert":
      return runUpsert(args);
    case "delete":
      return runDelete(args);
    default:
      throw new Error(`Unknown golink subcommand: ${subcommand}`);
  }
}
