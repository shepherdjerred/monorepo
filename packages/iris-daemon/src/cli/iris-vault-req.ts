import { parseArgs } from "node:util";
import { z } from "zod";
import { invokeBrokerCli } from "#src/cli/broker-client.ts";

const KindSchema = z.enum(["login", "card", "identity"]);

const USAGE_TEXT =
  'Usage: iris-vault request --tab <tabId> --kind <login|card|identity> [--include-identity] --reason "<why>"';

const [sub = "", ...rest] = process.argv.slice(2);
if (
  sub === "-h" ||
  sub === "--help" ||
  sub === "help" ||
  (sub === "request" && (rest.includes("-h") || rest.includes("--help")))
) {
  process.stdout.write(`${USAGE_TEXT}\n`);
  process.exit(0);
}
if (sub !== "request") {
  console.error(USAGE_TEXT);
  process.exit(2);
}

const { values } = parseArgs({
  args: rest,
  options: {
    tab: { type: "string" },
    kind: { type: "string" },
    "include-identity": { type: "boolean", default: false },
    reason: { type: "string" },
  },
});

const tabId = values.tab?.trim() ?? "";
const reason = values.reason?.trim() ?? "";
const kindParsed = KindSchema.safeParse(values.kind);
if (tabId.length === 0 || reason.length === 0 || !kindParsed.success) {
  console.error(
    'Usage: iris-vault request --tab <tabId> --kind <login|card|identity> [--include-identity] --reason "<why>"',
  );
  process.exit(2);
}

await invokeBrokerCli((ctx) => ({
  action: "vault_request",
  sessionId: ctx.sessionId,
  ...(ctx.toolCallId === undefined ? {} : { toolCallId: ctx.toolCallId }),
  idempotencyKey: ctx.idempotencyKey,
  tabId,
  kind: kindParsed.data,
  includeIdentity: values["include-identity"],
  reason,
}));
