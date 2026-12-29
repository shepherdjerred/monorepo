import { parseArgs } from "node:util";
import {
  CaseRefSchema,
  DraftSchema,
  ListSchema,
  NoteSchema,
  SuggestLinkSchema,
  TriageSchema,
  WatchSchema,
  WriteCaseSchema,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";
import {
  supportApiError,
  supportBaseUrl,
  supportClient,
  withSupportReviewUrl,
} from "@shepherdjerred/ops-clients/support/client.ts";
import { optionalEnv } from "#lib/config.ts";
import { resolveCredentialValues } from "#lib/credentials.ts";

const SUPPORT_AGENT_TOKEN = "SUPPORT_AGENT_TOKEN";
const WRITE_OPTIONS = ["expected-revision", "request-id"];
const COMMAND_OPTIONS = {
  whoami: [],
  list: [
    "product",
    "environment",
    "state",
    "filter",
    "search",
    "cursor",
    "limit",
  ],
  view: [],
  claim: WRITE_OPTIONS,
  triage: [...WRITE_OPTIONS, "state", "priority", "kind", "due-at"],
  note: [...WRITE_OPTIONS, "body-file"],
  draft: [...WRITE_OPTIONS, "body-file", "evidence-file", "topic"],
  "suggest-link": WRITE_OPTIONS,
  watch: ["cursor", "once"],
} as const;
const OPTIONS = {
  url: { type: "string" },
  json: { type: "boolean", default: false },
  product: { type: "string" },
  environment: { type: "string" },
  state: { type: "string" },
  filter: { type: "string" },
  search: { type: "string" },
  cursor: { type: "string" },
  limit: { type: "string" },
  "expected-revision": { type: "string" },
  "request-id": { type: "string" },
  priority: { type: "string" },
  kind: { type: "string" },
  "due-at": { type: "string" },
  "body-file": { type: "string" },
  "evidence-file": { type: "string" },
  topic: { type: "string" },
  once: { type: "boolean" },
} as const;

type Command = keyof typeof COMMAND_OPTIONS;

const SupportCommandSchema = z.custom<Command>(
  (value) => typeof value === "string" && Object.hasOwn(COMMAND_OPTIONS, value),
);

function parseSupportArgs(command: Command, args: string[]) {
  const parsed = parseArgs({
    args,
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const allowed = new Set(["url", "json", ...COMMAND_OPTIONS[command]]);
  if (Object.keys(parsed.values).some((key) => !allowed.has(key))) {
    throw new Error(
      "Option is unavailable for this command. See toolkit support --help.",
    );
  }
  return parsed;
}

type SupportArgs = ReturnType<typeof parseSupportArgs>;

function integer(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  return /^\d+$/u.test(value) ? Number(value) : Number.NaN;
}

function checkPositionals(command: Command, positionals: string[]): void {
  const count =
    command === "list" || command === "whoami"
      ? 0
      : command === "suggest-link"
        ? 2
        : 1;
  if (positionals.length !== count) {
    throw new Error(
      "Unexpected positional arguments. See toolkit support --help.",
    );
  }
}

async function readFile(
  file: string | undefined,
  kind: "body" | "evidence",
): Promise<string> {
  if (file === undefined || file === "") {
    throw new Error(`Supply --${kind}-file <path>.`);
  }
  try {
    const input = Bun.file(file);
    if (input.size <= 64 * 1024) return await input.text();
  } catch {
    throw new Error(`Could not read the ${kind} file.`);
  }
  throw new Error(`The ${kind} file exceeds 64 KiB.`);
}

async function readEvidence(file: string | undefined): Promise<unknown> {
  if (file === undefined) return [];
  const text = await readFile(file, "evidence");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("The evidence file must be a JSON array.");
  }
}

type SupportClient = ReturnType<typeof supportClient>;
type SupportCall = (client: SupportClient, baseUrl: string) => Promise<unknown>;

type PreparedCall = {
  write: boolean;
  call: SupportCall;
};

async function prepareWrite(
  command: Exclude<Command, "whoami" | "list" | "view" | "watch">,
  { values, positionals }: SupportArgs,
): Promise<(client: SupportClient) => Promise<WriteReceipt>> {
  const input = WriteCaseSchema.parse({
    id: positionals[0],
    expectedRevision: integer(values["expected-revision"]),
    requestId: values["request-id"],
  });
  switch (command) {
    case "claim":
      return async (client) => client.claim.mutate(input);
    case "triage": {
      const triage = TriageSchema.parse({
        ...input,
        state: values.state,
        priority: values.priority,
        kind: values.kind,
        dueAt: values["due-at"] === "none" ? null : values["due-at"],
      });
      return async (client) => client.triage.mutate(triage);
    }
    case "note":
    case "draft": {
      const body = await readFile(values["body-file"], "body");
      if (command === "note") {
        const note = NoteSchema.parse({ ...input, body });
        return async (client) => client.note.mutate(note);
      }
      const draft = DraftSchema.parse({
        ...input,
        body,
        topic: values.topic,
        evidence: await readEvidence(values["evidence-file"]),
      });
      return async (client) => client.draft.mutate(draft);
    }
    case "suggest-link": {
      const link = SuggestLinkSchema.parse({
        ...input,
        trackerId: positionals[1],
      });
      return async (client) => client.suggestLink.mutate(link);
    }
  }
}

async function prepareSupportCall(
  command: Command,
  args: SupportArgs,
): Promise<PreparedCall> {
  const { values, positionals } = args;
  checkPositionals(command, positionals);
  const id = positionals[0];
  switch (command) {
    case "whoami":
      return { write: false, call: async (client) => client.whoami.query() };
    case "list": {
      const input = ListSchema.parse({
        product: values.product,
        environment: values.environment,
        state: values.state,
        filter: values.filter,
        search: values.search,
        cursor: values.cursor,
        limit: integer(values.limit),
      });
      return {
        write: false,
        call: async (client, baseUrl) => {
          const page = await client.list.query(input);
          return {
            ...page,
            items: page.items.map((item) =>
              withSupportReviewUrl(item, baseUrl),
            ),
          };
        },
      };
    }
    case "view": {
      const input = CaseRefSchema.parse({ id });
      return {
        write: false,
        call: async (client, baseUrl) =>
          withSupportReviewUrl(await client.get.query(input), baseUrl),
      };
    }
    case "watch": {
      const input = WatchSchema.parse({ id, cursor: integer(values.cursor) });
      return {
        write: false,
        call: async (client) => client.watch.query(input),
      };
    }
    case "claim":
    case "triage":
    case "note":
    case "draft":
    case "suggest-link": {
      const write = await prepareWrite(command, args);
      return {
        write: true,
        call: async (client, baseUrl) =>
          withSupportReviewUrl(await write(client), baseUrl),
      };
    }
  }
}

const HELP = `toolkit support <COMMAND> [OPTIONS]

whoami                             Show the server-granted identity and scope
list                               Filter by --product, --environment, --state, --filter, --search, --limit, --cursor
view <SUP-ID>                      Read a case and its current revision
claim <SUP-ID>                     Assign a case to this agent
triage <SUP-ID>                    --priority, --kind, --state, --due-at <ISO UTC timestamp|none>
note <SUP-ID>                      --body-file <path>
draft <SUP-ID>                     --body-file <path>, --topic <generic question>, --evidence-file <JSON array>
suggest-link <SUP-ID> <TRACKER-ID> Propose a link to an existing Tracker issue
watch <SUP-ID> --once              Read one page of case events with --cursor <last nextCursor>

All case changes require --expected-revision, --request-id, and a native
agent or runner identity. All commands accept --json and --url.`;

async function supportAgentToken(baseUrl: string): Promise<string> {
  const configured = optionalEnv(SUPPORT_AGENT_TOKEN);
  if (configured !== undefined) return configured;
  if (baseUrl !== supportBaseUrl()) {
    throw new Error(`Set ${SUPPORT_AGENT_TOKEN} for a custom Support URL.`);
  }
  const credentials = await resolveCredentialValues([
    SUPPORT_AGENT_TOKEN,
  ]).catch(() => {
    throw new Error("Could not load the Support agent credential.");
  });
  const token = credentials[SUPPORT_AGENT_TOKEN];
  if (token === undefined || token.length === 0) {
    throw new Error("The broker returned no Support agent credential.");
  }
  return token;
}

export async function handleSupportCommand(
  command: string | undefined,
  args: string[],
): Promise<void> {
  if (
    command === undefined ||
    command === "--help" ||
    command === "-h" ||
    args.includes("--help")
  ) {
    console.log(HELP);
    return;
  }
  const known = SupportCommandSchema.safeParse(command);
  if (!known.success) {
    throw new Error("Unknown Support command. See toolkit support --help.");
  }
  const parsed = parseSupportArgs(known.data, args);
  const { write, call } = await prepareSupportCall(known.data, parsed);
  const baseUrl = supportBaseUrl(
    parsed.values.url ?? optionalEnv("SUPPORT_URL"),
  );
  const client = supportClient({
    baseUrl,
    write,
    token: await supportAgentToken(baseUrl),
    env: Bun.env,
  });
  try {
    const result = await call(client, baseUrl);
    console.log(JSON.stringify(result, null, parsed.values.json ? 0 : 2));
  } catch (error) {
    throw supportApiError(error);
  }
}
