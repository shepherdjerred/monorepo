import { callOptions } from "#lib/artifacts/client.ts";
import { EXIT, redactTokens } from "#lib/artifacts/errors.ts";
import { onlyPositional, parseCommandArgs, parseId } from "./options.ts";
import type { Runtime } from "./runtime.ts";

export const STATE_HELP = `toolkit artifacts state <artifactId> [--json]
  Read the reviewer's persisted form/decision state for an artifact.

Options:
  --url <url>  Service URL (default: ARTIFACTS_URL or config)
  --json       Print the full state object as JSON on stdout
`;

const OPTIONS = {
  url: { type: "string" },
  json: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

function formatTimestamp(timestamp: string): string {
  return timestamp.slice(0, 19).replace("T", " ");
}

export async function stateCommand(
  args: string[],
  runtime: Runtime,
): Promise<number> {
  const { values, positionals } = parseCommandArgs("state", args, OPTIONS);
  if (values.help) {
    await runtime.io.stdout(STATE_HELP);
    return EXIT.ok;
  }
  const artifactId = parseId(
    onlyPositional("state", positionals, "artifactId"),
    "artifactId",
  );
  const client = await runtime.connect({ url: values.url, actor: "optional" });
  try {
    const state = await client.trpc.state.get.query(
      { artifactId },
      callOptions(runtime.signal),
    );
    if (values.json) {
      await runtime.io.stdout(
        `${redactTokens(JSON.stringify(state, null, 2))}\n`,
      );
      return EXIT.ok;
    }
    if (state === null) {
      await runtime.io.stdout("No saved state for this artifact.\n");
      return EXIT.ok;
    }
    const status =
      state.submittedRev === null
        ? "draft"
        : state.submittedRev === state.revision
          ? `submitted (rev ${String(state.submittedRev)})`
          : `draft updated (submitted rev ${String(state.submittedRev)})`;
    const lines = [
      `Artifact: ${state.artifactId}`,
      `Revision: ${String(state.revision)} · ${status}`,
      `Updated:  ${formatTimestamp(state.updatedAt)} by ${state.updatedBy.name}`,
      ...(state.submissionThreadId === null
        ? []
        : [`Thread:   ${state.submissionThreadId}`]),
      "",
      JSON.stringify(state.data, null, 2),
    ];
    await runtime.io.stdout(`${redactTokens(lines.join("\n"))}\n`);
    return EXIT.ok;
  } catch (error) {
    throw client.explain(error);
  }
}
