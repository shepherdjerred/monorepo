import { parseArgs, type ParseArgsConfig } from "node:util";
import { z } from "zod";
import type { HostCliExecutor } from "#src/node/broker-executors.ts";
import type {
  CliGateOutcome,
  HostCliGate,
  HostCliRequest,
} from "#src/node/gates/gate-helpers.ts";
import type { ApprovalDescriptor } from "#src/node/permissions/action-item.ts";

/**
 * Gate for `toolkit storm-forum`. It parses arguments with the same
 * `node:util` parser as the command, so the text Jerred approves is the text
 * that gets posted. Anything it does not recognize is refused.
 */

const STRING = { type: "string" } as const;
const JSON_FLAG = { json: { type: "boolean" } } as const;

type CommandSpec = {
  readonly write: boolean;
  readonly options: NonNullable<ParseArgsConfig["options"]>;
};

const COMMANDS: ReadonlyMap<string, CommandSpec> = new Map([
  ["nodes", { write: false, options: JSON_FLAG }],
  [
    "threads",
    { write: false, options: { ...JSON_FLAG, forum: STRING, page: STRING } },
  ],
  [
    "read",
    { write: false, options: { ...JSON_FLAG, post: STRING, page: STRING } },
  ],
  [
    "post",
    {
      write: true,
      options: { ...JSON_FLAG, forum: STRING, title: STRING, message: STRING },
    },
  ],
  ["reply", { write: true, options: { ...JSON_FLAG, message: STRING } }],
  ["edit", { write: true, options: { ...JSON_FLAG, message: STRING } }],
]);

const HELP_WORDS = new Set(["help", "--help", "-h"]);

const IdSchema = z.string().regex(/^[1-9]\d{0,9}$/u);
const TextSchema = z.string().regex(/\S/u);

const WriteSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("post"),
    positionals: z.tuple([]),
    forum: IdSchema,
    title: TextSchema,
    message: TextSchema,
  }),
  z.object({
    action: z.literal("reply"),
    positionals: z.tuple([IdSchema]),
    message: TextSchema,
  }),
  z.object({
    action: z.literal("edit"),
    positionals: z.tuple([IdSchema]),
    message: TextSchema,
  }),
]);
type ForumWrite = z.infer<typeof WriteSchema>;

function deny(reason: string): CliGateOutcome {
  return { decision: "deny", reason: `Blocked: ${reason}` };
}

function describeWrite(write: ForumWrite): {
  readonly summary: string;
  readonly target: Readonly<Record<string, string>>;
} {
  switch (write.action) {
    case "post":
      return {
        summary: `Post "${write.title}" in forum ${write.forum}`,
        target: { forumId: write.forum, title: write.title },
      };
    case "reply":
      return {
        summary: `Reply to forum thread ${write.positionals[0]}`,
        target: { threadId: write.positionals[0] },
      };
    case "edit":
      return {
        summary: `Replace the text of forum post ${write.positionals[0]}`,
        target: { postId: write.positionals[0] },
      };
  }
}

export function classifyForumCliArgs(args: readonly string[]): CliGateOutcome {
  const [command = "help", ...rest] = args;
  if (HELP_WORDS.has(command)) return { decision: "allow" };
  const spec = COMMANDS.get(command);
  if (spec === undefined) {
    return deny(
      `storm-forum subcommand "${command}" is not permitted from sandboxed Iris.`,
    );
  }
  if (rest.length === 1 && HELP_WORDS.has(rest[0] ?? "")) {
    return { decision: "allow" };
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: spec.options,
      allowPositionals: true,
    });
  } catch (error) {
    return deny(error instanceof Error ? error.message : String(error));
  }
  if (!spec.write) return { decision: "allow" };

  const write = WriteSchema.safeParse({
    action: command,
    positionals: parsed.positionals,
    ...parsed.values,
  });
  if (!write.success) {
    return deny(
      `invalid arguments for storm-forum ${command}. ${z.prettifyError(write.error)}`,
    );
  }
  const { summary, target } = describeWrite(write.data);
  return {
    decision: "require_approval",
    descriptor: {
      kind: "forum_write",
      scopeKey: "forum:write",
      scopeLabel: "Posting to The Storm's forum",
      onceOnly: false,
      risk: "high",
      summary,
      details: {
        action: write.data.action,
        ...target,
        message: write.data.message,
      },
    },
  };
}

const NodesOutputSchema = z.object({
  nodes: z.array(z.object({ id: z.number(), title: z.string() })),
});
const ReadOutputSchema = z.object({
  thread: z.object({ title: z.string() }),
  posts: z.array(z.object({ author: z.string() })),
});

function detailString(descriptor: ApprovalDescriptor, key: string): string {
  const value = descriptor.details[key];
  return typeof value === "string" ? value : "";
}

function lookupArgs(descriptor: ApprovalDescriptor): string[] {
  const threadId = detailString(descriptor, "threadId");
  if (threadId !== "") return ["read", threadId, "--json"];
  const postId = detailString(descriptor, "postId");
  if (postId !== "") return ["read", "--post", postId, "--json"];
  return ["nodes", "--json"];
}

/** The forum name, or the thread title and (for an edit) the post's author. */
function readTargetNames(
  descriptor: ApprovalDescriptor,
  stdout: string,
): Readonly<Record<string, string>> | null {
  const output: unknown = JSON.parse(stdout);
  const forumId = detailString(descriptor, "forumId");
  if (forumId !== "") {
    const node = NodesOutputSchema.parse(output).nodes.find(
      (candidate) => String(candidate.id) === forumId,
    );
    return node === undefined ? null : { forumTitle: node.title };
  }
  const { thread, posts } = ReadOutputSchema.parse(output);
  const author = posts[0]?.author;
  return {
    threadTitle: thread.title,
    ...(author === undefined || detailString(descriptor, "postId") === ""
      ? {}
      : { postAuthor: author }),
  };
}

/** IDs alone tell Jerred little, so name the target before asking him. */
async function nameTarget(
  descriptor: ApprovalDescriptor,
  req: HostCliRequest,
  execute: HostCliExecutor,
): Promise<CliGateOutcome> {
  const lookup = await execute({ ...req, args: lookupArgs(descriptor) });
  if (!lookup.ok) {
    return {
      decision: "deny",
      reason: lookup.error ?? lookup.stderr ?? "The forum did not answer.",
    };
  }
  const names = readTargetNames(descriptor, lookup.stdout ?? "");
  if (names === null) {
    return {
      decision: "deny",
      reason: `No forum with ID ${detailString(descriptor, "forumId")} is visible to the forum account.`,
    };
  }
  return {
    decision: "require_approval",
    descriptor: {
      ...descriptor,
      details: { ...descriptor.details, ...names },
    },
  };
}

export const FORUM_GATE: HostCliGate = {
  label: "The forum write",
  autonomousError:
    "Denied: autonomous heartbeat runs cannot post to The Storm's forum. Ask Jerred in an interactive chat.",
  classify: (req, { execute }) => {
    const outcome = classifyForumCliArgs(req.args);
    return outcome.decision === "require_approval"
      ? nameTarget(outcome.descriptor, req, execute)
      : outcome;
  },
};
