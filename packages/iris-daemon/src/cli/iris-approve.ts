import { z } from "zod";
import { invokeBrokerCli } from "#src/cli/broker-client.ts";
import { parseTaskPlan } from "#src/cli/task-plan.ts";

const USAGE_TEXT = `Usage: iris-approve <<'JSON'
{
  "title": "Ban 2 players for harassment",
  "items": [
    { "run": ["mc", "cmd", "--target", "live", "ban Steve harassment"], "reason": "3 threats in chat today" },
    { "login": "shop.example.com" },
    { "card": "shop.example.com", "address": true },
    { "site": "grafana.example.ts.net", "reason": "It has no tool of its own" }
  ]
}
JSON

Asks once for everything a task needs. Then run exactly those commands.`;

const [flag] = process.argv.slice(2);
if (flag !== undefined) {
  const wantsHelp = flag === "-h" || flag === "--help" || flag === "help";
  console.error(USAGE_TEXT);
  process.exit(wantsHelp ? 0 : 2);
}

try {
  const { title, items } = parseTaskPlan(
    await new Response(Bun.stdin.stream()).text(),
  );
  await invokeBrokerCli((ctx) => ({
    action: "approve_task",
    sessionId: ctx.sessionId,
    idempotencyKey: ctx.idempotencyKey,
    title,
    items,
  }));
} catch (error) {
  const reason =
    error instanceof z.ZodError
      ? z.prettifyError(error)
      : error instanceof Error
        ? error.message
        : String(error);
  console.error(`${reason}\n\n${USAGE_TEXT}`);
  process.exit(2);
}
