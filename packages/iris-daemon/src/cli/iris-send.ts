import { readFile } from "node:fs/promises";
import { parseArgs as parseCliArgs } from "node:util";
import { invokeBrokerCli } from "#src/cli/broker-client.ts";

function usage(exitCode = 2): never {
  const text = [
    "Usage:",
    "  iris-send imessage --to <handle> --body <text> [--dry-run]",
    "  iris-send email --to <addr> [--to <addr2>] [--cc <addr>] [--bcc <addr>] [--from <addr>] --subject <text> (--body <text> | --file <path> | --stdin) [--attach <path>] [--dry-run]",
  ].join("\n");
  if (exitCode === 0) {
    process.stdout.write(`${text}\n`);
  } else {
    console.error(text);
  }
  process.exit(exitCode);
}

function splitAddresses(values: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of values ?? []) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed !== "") out.push(trimmed);
    }
  }
  return out;
}

async function runImessage(argv: readonly string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) usage(0);
  let parsed: ReturnType<typeof parseCliArgs>;
  try {
    parsed = parseCliArgs({
      args: [...argv],
      options: {
        to: { type: "string" },
        body: { type: "string" },
        "dry-run": { type: "boolean", default: false },
      },
    });
  } catch {
    usage();
  }
  const to = typeof parsed.values["to"] === "string" ? parsed.values["to"] : "";
  const body =
    typeof parsed.values["body"] === "string" ? parsed.values["body"] : "";
  if (to === "" || body === "") usage();
  await invokeBrokerCli((ctx) => ({
    action: "send_imessage",
    sessionId: ctx.sessionId,
    ...(ctx.toolCallId === undefined ? {} : { toolCallId: ctx.toolCallId }),
    idempotencyKey: ctx.idempotencyKey,
    to,
    body,
    dryRun: parsed.values["dry-run"] === true,
  }));
}

async function resolveEmailBody(options: {
  readonly body: string | undefined;
  readonly file: string | undefined;
  readonly stdin: boolean;
}): Promise<string> {
  const count = [
    options.body !== undefined,
    options.file !== undefined,
    options.stdin,
  ].filter(Boolean).length;
  if (count !== 1) usage();
  if (options.file !== undefined) return readFile(options.file, "utf8");
  if (options.body !== undefined) return options.body;
  return new Response(Bun.stdin.stream()).text();
}

async function runEmail(argv: readonly string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) usage(0);
  const parsed = (() => {
    try {
      return parseCliArgs({
        args: [...argv],
        options: {
          to: { type: "string", multiple: true },
          cc: { type: "string", multiple: true },
          bcc: { type: "string", multiple: true },
          from: { type: "string" },
          subject: { type: "string" },
          body: { type: "string" },
          file: { type: "string" },
          stdin: { type: "boolean", default: false },
          attach: { type: "string", multiple: true },
          "dry-run": { type: "boolean", default: false },
        },
      });
    } catch {
      usage();
    }
  })();

  const to = splitAddresses(parsed.values.to);
  const cc = splitAddresses(parsed.values.cc);
  const bcc = splitAddresses(parsed.values.bcc);
  const subject = (parsed.values.subject ?? "").trim();
  const from = parsed.values.from?.trim();
  if (subject === "" || to.length === 0) usage();

  const body = await resolveEmailBody({
    body: parsed.values.body,
    file: parsed.values.file,
    stdin: parsed.values.stdin,
  });
  if (body.trim() === "") usage();

  await invokeBrokerCli((ctx) => ({
    action: "send_email",
    sessionId: ctx.sessionId,
    ...(ctx.toolCallId === undefined ? {} : { toolCallId: ctx.toolCallId }),
    idempotencyKey: ctx.idempotencyKey,
    to,
    cc,
    bcc,
    ...(from === undefined || from === "" ? {} : { from }),
    subject,
    body,
    attachments: parsed.values.attach ?? [],
    dryRun: parsed.values["dry-run"],
  }));
}

async function main(): Promise<void> {
  const [sub = "", ...rest] = process.argv.slice(2);
  switch (sub) {
    case "--help":
    case "-h":
    case "help": {
      return usage(0);
    }
    case "imessage": {
      await runImessage(rest);
      return;
    }
    case "email": {
      await runEmail(rest);
      return;
    }
    default: {
      return usage();
    }
  }
}

await main();
