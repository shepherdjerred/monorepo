import { HostCliToolSchema } from "@shepherdjerred/iris-protocol/approvals";
import { invokeBrokerCli } from "#src/cli/broker-client.ts";

const USAGE_TEXT =
  "Usage: iris-proxy <browser|tracker|ha|mc|discord|storm-forum|facet|monarch|media|feeds|msgs|mail|cal|contacts> [args...]";

const [rawTool, ...toolArgs] = process.argv.slice(2);
if (rawTool === "-h" || rawTool === "--help" || rawTool === "help") {
  process.stdout.write(`${USAGE_TEXT}\n`);
  process.exit(0);
}

const parsedTool = HostCliToolSchema.safeParse(rawTool);
if (!parsedTool.success) {
  process.stderr.write(`${USAGE_TEXT}\n`);
  process.exit(2);
}

await invokeBrokerCli((ctx) => ({
  action: "host_cli",
  sessionId: ctx.sessionId,
  ...(ctx.toolCallId === undefined ? {} : { toolCallId: ctx.toolCallId }),
  idempotencyKey: ctx.idempotencyKey,
  tool: parsedTool.data,
  args: toolArgs,
  cwd: process.cwd(),
}));
