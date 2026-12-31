import { parseStormForumArgs } from "./args.ts";
import {
  STORM_FORUM_URL,
  StormForumClient,
  StormForumError,
  type StormForumFetch,
} from "./client.ts";
import { runStormForumCommand } from "./commands.ts";

const EXIT_ERROR = 2;

const HELP = `Usage: toolkit storm-forum <command> [arguments] [--json]

Read The Storm's XenForo forum (${STORM_FORUM_URL}) and post to it.
This is the public player forum; the agents' Tracker Forum is \`toolkit forum\`.

Commands:
  nodes                                   List the categories and forums the account can see
  threads [--forum <node-id>] [--page <n>]
                                          List threads, newest activity first
  read <thread-id> [--page <n>]           Show a page of posts with their BBCode
  read --post <post-id>                   Show one post with its BBCode
  post --forum <node-id> --title <text> --message <bbcode>
                                          Start a thread
  reply <thread-id> --message <bbcode>    Reply to a thread
  edit <post-id> --message <bbcode>       Replace a post's text

For text in a file, pass --message "$(cat post.bbcode.txt)". Write
--message=<bbcode> when the text starts with a dash.

The STORM_FORUM_API_KEY credential is a XenForo user key: posts appear under its
account and follow that account's permissions. Exit codes: 0 ok, 2 error.
`;

const API_KEY_NAME = "STORM_FORUM_API_KEY";

export type StormForumDeps = {
  /** Called only after the arguments are valid, so usage errors need no credential. */
  readonly resolveCredentials: (
    names: readonly string[],
  ) => Promise<Readonly<Record<string, string>>>;
  readonly fetchFn?: StormForumFetch;
};

const HELP_WORDS = new Set(["help", "--help", "-h"]);

function printLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

function reportError(message: string): void {
  console.error(`Error: ${message}`);
  process.exitCode = EXIT_ERROR;
}

async function createClient(deps: StormForumDeps): Promise<StormForumClient> {
  const values = await deps.resolveCredentials([API_KEY_NAME]);
  const apiKey = (values[API_KEY_NAME] ?? "").trim();
  if (apiKey === "") {
    throw new StormForumError(
      'STORM_FORUM_API_KEY is empty. See "The Storm forum" in packages/toolkit/README.md for how to create the key.',
    );
  }
  return new StormForumClient({
    apiKey,
    ...(deps.fetchFn === undefined ? {} : { fetchFn: deps.fetchFn }),
  });
}

export async function handleStormForumCommand(
  subcommand: string | undefined,
  args: string[],
  deps: StormForumDeps,
): Promise<void> {
  if (
    subcommand === undefined ||
    HELP_WORDS.has(subcommand) ||
    (args.length === 1 && HELP_WORDS.has(args[0] ?? ""))
  ) {
    printLine(HELP);
    return;
  }
  const parsed = parseStormForumArgs(subcommand, args);
  if (!parsed.ok) {
    reportError(
      `${parsed.error}\nRun \`toolkit storm-forum --help\` for usage.`,
    );
    return;
  }
  try {
    const output = await runStormForumCommand(
      await createClient(deps),
      parsed.invocation,
    );
    printLine(parsed.json ? JSON.stringify(output.json, null, 2) : output.text);
  } catch (error) {
    if (!(error instanceof StormForumError)) throw error;
    reportError(error.message);
  }
}
