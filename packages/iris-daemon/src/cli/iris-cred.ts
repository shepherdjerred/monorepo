import { invokeBrokerCli } from "#src/cli/broker-client.ts";

function parseCredArgs(args: readonly string[]): {
  readonly itemRef: string;
  readonly envVar: string;
  readonly command: readonly string[];
} | null {
  if (args[0] !== "exec") return null;
  let itemRef = "";
  let envVar = "";
  let sepIndex = -1;

  for (let i = 1; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") {
      sepIndex = i;
      break;
    }
    const nextVal = args[i + 1];
    if (token === "--item" && nextVal !== undefined) {
      itemRef = nextVal;
      i += 1;
    } else if (token === "--env" && nextVal !== undefined) {
      envVar = nextVal;
      i += 1;
    }
  }

  const command = sepIndex === -1 ? [] : args.slice(sepIndex + 1);
  if (itemRef === "" || envVar === "" || command.length === 0) return null;
  return { itemRef, envVar, command };
}

const USAGE_TEXT =
  "Usage: iris-cred exec --item <op://...> --env <ENV_VAR> -- <command...>";

function hasHelpFlagBeforeSeparator(args: readonly string[]): boolean {
  if (args[0] === "help") return true;
  for (const token of args) {
    if (token === "--") return false;
    if (token === "-h" || token === "--help") return true;
  }
  return false;
}

const rawArgs = process.argv.slice(2);
if (hasHelpFlagBeforeSeparator(rawArgs)) {
  process.stdout.write(`${USAGE_TEXT}\n`);
  process.exit(0);
}

const parsedArgs = parseCredArgs(rawArgs);
if (parsedArgs === null) {
  console.error(USAGE_TEXT);
  process.exit(2);
}

await invokeBrokerCli((ctx) => ({
  action: "credential_exec",
  sessionId: ctx.sessionId,
  ...(ctx.toolCallId === undefined ? {} : { toolCallId: ctx.toolCallId }),
  idempotencyKey: ctx.idempotencyKey,
  itemRef: parsedArgs.itemRef,
  envVar: parsedArgs.envVar,
  command: [...parsedArgs.command],
  cwd: process.cwd(),
}));
