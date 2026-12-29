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
} from "@shepherdjerred/support/contract";
import { z } from "zod";
import type { supportClient } from "#lib/support-client.ts";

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

export const SupportCommandSchema = z.custom<Command>(
  (value) => typeof value === "string" && Object.hasOwn(COMMAND_OPTIONS, value),
);

export function parseSupportArgs(command: Command, args: string[]) {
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
    case "note": {
      const note = NoteSchema.parse({
        ...input,
        body: await readFile(values["body-file"], "body"),
      });
      return async (client) => client.note.mutate(note);
    }
    case "draft": {
      const draft = DraftSchema.parse({
        ...input,
        body: await readFile(values["body-file"], "body"),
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

function withReviewUrl<T extends { id: string }>(
  record: T,
  baseUrl: string,
): T & { reviewUrl: string } {
  const url = new URL(`${baseUrl}/`);
  url.searchParams.set("case", record.id);
  return { ...record, reviewUrl: url.href };
}

export async function prepareSupportCall(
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
            items: page.items.map((item) => withReviewUrl(item, baseUrl)),
          };
        },
      };
    }
    case "view": {
      const input = CaseRefSchema.parse({ id });
      return {
        write: false,
        call: async (client, baseUrl) =>
          withReviewUrl(await client.get.query(input), baseUrl),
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
          withReviewUrl(await write(client), baseUrl),
      };
    }
  }
}
