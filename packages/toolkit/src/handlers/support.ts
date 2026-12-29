import {
  parseSupportArgs,
  prepareSupportCall,
  SupportCommandSchema,
} from "#commands/support.ts";
import {
  supportApiError,
  supportBaseUrl,
  supportClient,
} from "#lib/support-client.ts";

const HELP = `toolkit support <COMMAND> [OPTIONS]

whoami                             Show the server-granted identity and scope
list                               Search and filter the case queue
                                   --product, --environment, --state,
                                   --filter, --search, --limit, --cursor
view <SUP-ID>                      Read a case and its current revision
claim <SUP-ID>                     Assign a case to this agent
triage <SUP-ID>                    --priority, --kind, --state,
                                   --due-at <ISO UTC timestamp|none>
note <SUP-ID>                      --body-file <path>
draft <SUP-ID>                     --body-file <path>, --topic <generic question>,
                                   --evidence-file <JSON array>
suggest-link <SUP-ID> <TRACKER-ID> Propose a link to an existing Tracker issue
watch <SUP-ID> --once              Read one page of case events
                                   --cursor <last nextCursor>

All case changes require --expected-revision, --request-id, and a native
agent or runner identity. All commands accept --json and --url.`;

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
  const baseUrl = supportBaseUrl(parsed.values.url);
  const client = supportClient(baseUrl, write);
  try {
    console.log(
      JSON.stringify(
        await call(client, baseUrl),
        null,
        parsed.values.json ? 0 : 2,
      ),
    );
  } catch (error) {
    throw supportApiError(error);
  }
}
