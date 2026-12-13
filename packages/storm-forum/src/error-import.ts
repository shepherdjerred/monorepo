import { createHash, randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import { z } from "zod";
import type { Stage } from "./config.ts";
import { runPhp } from "./process.ts";

const CURSOR_PATH = "/var/lib/storm-forum/errors-cursor.json";
const Anchor = z
  .string()
  .regex(/^[a-f0-9]{64}$/u)
  .nullable();
const Cursor = z.strictObject({
  lastId: z.number().int().nonnegative(),
  anchor: Anchor,
});
const Id = z.coerce.number().int().nonnegative();
const Entry = z.strictObject({
  error_id: Id,
  exception_date: Id,
  filename: z
    .string()
    .regex(/^src\/addons\/Storm\/Forum\/(?:[\w-]+\/)*[\w-]+\.php$/u),
  line: Id,
  anchor: Anchor.refine((value) => value !== null),
});
const Batch = z.strictObject({
  latest: Id,
  anchor: Anchor,
  errors: z.array(Entry).max(10),
});
const Latest = z.strictObject({ latest: Id, anchor: Anchor });
const Receipt = z.object({ id: z.string() });

type Entry = z.infer<typeof Entry>;
type Run = (args: readonly string[]) => Promise<string>;

function lastJson(output: string): unknown {
  return JSON.parse(output.trim().split("\n").at(-1) ?? "") as unknown;
}

/** Stable ids make a retry safe if the worker dies after a successful POST. */
export function forumErrorEnvelope(
  stage: Stage,
  entry: Entry,
): { id: string; body: string } {
  const id = createHash("sha256")
    .update(
      `storm-forum-addon-v2:${stage}:${String(entry.error_id)}:${String(entry.exception_date)}:${entry.filename}:${String(entry.line)}`,
    )
    .digest("hex")
    .slice(0, 32);
  const event = {
    event_id: id,
    timestamp: entry.exception_date,
    platform: "php",
    level: "error",
    environment: stage === "prod" ? "production" : "beta",
    ...(Bun.env["VERSION"] === undefined
      ? {}
      : { release: Bun.env["VERSION"] }),
    exception: {
      values: [
        {
          type: "ForumAddonError",
          value: "Forum addon error (details redacted)",
          stacktrace: {
            frames: [
              { filename: entry.filename, lineno: entry.line, in_app: true },
            ],
          },
        },
      ],
    },
  };
  return {
    id,
    body: `${JSON.stringify({ event_id: id })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n`,
  };
}

async function writeCursor(
  path: string,
  lastId: number,
  anchor: string | null,
): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await Bun.write(temporary, JSON.stringify({ lastId, anchor }));
  await rename(temporary, path);
}

export async function importForumErrors(options: {
  stage: Stage;
  dsn: string | undefined;
  cursorPath?: string;
  run?: Run;
  send?: (input: URL, init: RequestInit) => Promise<Response>;
}): Promise<void> {
  if (options.dsn === undefined || options.dsn.length === 0) return;
  const dsn = new URL(options.dsn);
  const projectId = dsn.pathname.replace(/^\//u, "");
  if (
    !/^\d+$/u.test(projectId) ||
    dsn.username.length === 0 ||
    dsn.password.length > 0
  ) {
    throw new Error("Invalid forum Errors DSN");
  }
  const endpoint = new URL(`/api/${projectId}/envelope/`, dsn.origin);
  const path = options.cursorPath ?? CURSOR_PATH;
  const run = options.run ?? ((args) => runPhp(args, "/app/forum", 10_000));
  const file = Bun.file(path);
  if (!(await file.exists())) {
    const latest = Latest.parse(
      lastJson(
        await run([
          "/opt/storm-forum/runtime/reportable-errors.php",
          "--latest",
        ]),
      ),
    );
    await writeCursor(path, latest.latest, latest.anchor);
    return;
  }
  let { lastId, anchor } = Cursor.parse(await file.json());
  const readBatch = async (cursor: number) =>
    Batch.parse(
      lastJson(
        await run([
          "/opt/storm-forum/runtime/reportable-errors.php",
          "--after",
          String(cursor),
        ]),
      ),
    );
  let batch = await readBatch(lastId);
  if (lastId > 0 && (batch.latest < lastId || batch.anchor !== anchor)) {
    // XenForo may truncate its error log and restart its auto-increment IDs.
    lastId = 0;
    await writeCursor(path, lastId, null);
    batch = await readBatch(lastId);
  }
  for (const entry of batch.errors) {
    if (entry.error_id <= lastId)
      throw new Error("Forum error batch is not ordered");
    const envelope = forumErrorEnvelope(options.stage, entry);
    const response = await (options.send ?? fetch)(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${dsn.username}`,
      },
      body: envelope.body,
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok)
      throw new Error(
        `Forum error delivery failed: HTTP ${String(response.status)}`,
      );
    const receipt = Receipt.parse(await response.json());
    if (receipt.id !== envelope.id)
      throw new Error("Forum error receipt did not match event");
    lastId = entry.error_id;
    anchor = entry.anchor;
    await writeCursor(path, lastId, anchor);
  }
}
