import { parseArgs, type ParseArgsConfig } from "node:util";
import { z } from "zod";

/** Arguments of each `toolkit storm-forum` command, validated before any request. */

const IdSchema = z
  .string()
  .regex(/^[1-9]\d{0,9}$/u, "must be a positive number");
const TextSchema = z.string().regex(/\S/u, "must not be blank");
const PageSchema = IdSchema.default("1");
const NoPositionals = z.tuple([]);

const InvocationSchema = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("nodes"), positionals: NoPositionals }),
  z.strictObject({
    command: z.literal("threads"),
    positionals: NoPositionals,
    forum: IdSchema.optional(),
    page: PageSchema,
  }),
  z.strictObject({
    command: z.literal("read"),
    positionals: z.array(IdSchema).max(1),
    post: IdSchema.optional(),
    page: PageSchema,
  }),
  z.strictObject({
    command: z.literal("post"),
    positionals: NoPositionals,
    forum: IdSchema,
    title: TextSchema.max(150),
    message: TextSchema,
  }),
  z.strictObject({
    command: z.literal("reply"),
    positionals: z.tuple([IdSchema]),
    message: TextSchema,
  }),
  z.strictObject({
    command: z.literal("edit"),
    positionals: z.tuple([IdSchema]),
    message: TextSchema,
  }),
]);
export type StormForumInvocation = z.infer<typeof InvocationSchema>;

const OPTIONS = {
  json: { type: "boolean" },
  forum: { type: "string" },
  page: { type: "string" },
  post: { type: "string" },
  title: { type: "string" },
  message: { type: "string" },
} satisfies ParseArgsConfig["options"];

export type ParsedStormForumArgs =
  | {
      readonly ok: true;
      readonly json: boolean;
      readonly invocation: StormForumInvocation;
    }
  | { readonly ok: false; readonly error: string };

export function parseStormForumArgs(
  command: string,
  args: string[],
): ParsedStormForumArgs {
  let parsed;
  try {
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const { json = false, ...values } = parsed.values;
  const result = InvocationSchema.safeParse({
    command,
    positionals: parsed.positionals,
    ...values,
  });
  if (!result.success) {
    return {
      ok: false,
      error: `invalid arguments for '${command}'\n${z.prettifyError(result.error)}`,
    };
  }
  const invocation = result.data;
  if (
    invocation.command === "read" &&
    (invocation.post === undefined) === (invocation.positionals.length === 0)
  ) {
    return { ok: false, error: "read takes <thread-id> or --post <post-id>" };
  }
  return { ok: true, json, invocation };
}
