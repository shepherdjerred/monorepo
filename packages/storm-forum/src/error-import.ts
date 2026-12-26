import { createHash, randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import { removeCredentials } from "@shepherdjerred/bugsink-config/scrub";
import { z } from "zod";
import type { Stage } from "./config.ts";
import { runPhp } from "./process.ts";

const CURSOR_PATH = "/var/lib/storm-forum/errors-cursor.json";
const Anchor = z
  .string()
  .regex(/^[a-f0-9]{64}$/u)
  .nullable();
const BoundaryId = z.string().regex(/^[a-f0-9]{32}$/u);
const AddonFilename = z
  .string()
  .regex(/^src\/addons\/Storm\/Forum\/(?:[\w-]+\/)*[\w-]+\.php$/u);
const Entrypoint = z
  .string()
  .regex(/^[A-Za-z_\\][\w\\]{0,127}(?:::\w{1,64})?$/u);
const ExceptionClass = z.string().regex(/^[A-Za-z_\\][\w\\]{0,127}$/u);
const Cursor = z.strictObject({
  lastId: z.number().int().nonnegative(),
  anchor: Anchor,
  boundaryLastId: BoundaryId.nullable().optional(),
  boundaryAnchor: Anchor.optional(),
});
/** Cut to 8 KiB and without credentials or call arguments (ErrorDetails.php). */
const ReportedError = z.strictObject({
  type: z.string(),
  message: z.string(),
  frames: z.array(
    z.strictObject({
      file: z.string().nullable(),
      line: z.number().int().nonnegative(),
      function: z.string().nullable(),
    }),
  ),
});
const Id = z.coerce.number().int().nonnegative();
const XfErrorLogEntry = z.strictObject({
  source: z.literal("xf_error_log").optional(),
  error_id: Id,
  exception_date: Id,
  filename: AddonFilename,
  line: Id,
  exceptions: z.array(ReportedError),
  anchor: Anchor.refine((value) => value !== null),
});
const AddonBoundaryEntry = z.strictObject({
  source: z.literal("addon_boundary"),
  boundary_id: BoundaryId,
  exception_date: Id,
  filename: AddonFilename,
  line: Id,
  entrypoint: Entrypoint,
  origin: z.enum(["addon", "trace", "entrypoint"]),
  exception_class: ExceptionClass,
  exceptions: z.array(ReportedError),
  anchor: Anchor.refine((value) => value !== null),
});
const Entry = z.union([XfErrorLogEntry, AddonBoundaryEntry]);
const Batch = z.strictObject({
  latest: Id,
  anchor: Anchor,
  boundary_latest: BoundaryId.nullable().optional(),
  boundary_anchor: Anchor.optional(),
  errors: z.array(Entry).max(10),
});
const Latest = z.strictObject({
  latest: Id,
  anchor: Anchor,
  boundary_latest: BoundaryId.nullable().optional(),
  boundary_anchor: Anchor.optional(),
});
const Receipt = z.object({ id: z.string() });

type Entry = z.infer<typeof Entry>;
type ReportedError = z.infer<typeof ReportedError>;
type Batch = z.infer<typeof Batch>;
type CursorState = z.infer<typeof Cursor>;
type Run = (args: readonly string[]) => Promise<string>;
type Send = (input: URL, init: RequestInit) => Promise<Response>;

function lastJson(output: string): unknown {
  return JSON.parse(output.trim().split("\n").at(-1) ?? "") as unknown;
}

type EventException = {
  type: string;
  value: string;
  stacktrace: {
    frames: {
      filename: string;
      lineno?: number;
      function?: string;
      in_app: boolean;
    }[];
  };
};

function isAddonFile(file: string | null): boolean {
  return (
    file?.startsWith("src/addons/Storm/Forum/") === true &&
    file !== "src/addons/Storm/Forum/Service/ErrorBoundary.php"
  );
}

function eventException(error: ReportedError): EventException {
  return {
    type: error.type,
    value: removeCredentials(error.message),
    stacktrace: {
      frames: error.frames.map((frame) => ({
        filename: frame.file ?? "[internal]",
        ...(frame.line === 0 ? {} : { lineno: frame.line }),
        ...(frame.function === null ? {} : { function: frame.function }),
        in_app: isAddonFile(frame.file),
      })),
    },
  };
}

/** The deepest cause first, as Errors expects. */
function eventExceptions(entry: Entry): EventException[] {
  const exceptions = entry.exceptions.map((error) => eventException(error));
  const isTraced = exceptions.some(({ stacktrace }) =>
    stacktrace.frames.some((frame) => frame.in_app),
  );
  if (isTraced) return exceptions;
  // Errors groups by the frames that are ours. When the stack has none, the
  // entrypoint that caught the exception is its outermost call.
  const caller = {
    filename: entry.filename,
    ...(entry.line === 0 ? {} : { lineno: entry.line }),
    ...(entry.source === "addon_boundary"
      ? { function: entry.entrypoint }
      : {}),
    in_app: true,
  };
  const caught = exceptions.pop() ?? {
    type:
      entry.source === "addon_boundary" ? entry.exception_class : "Throwable",
    value: "The forum recorded this error before it kept messages",
    stacktrace: { frames: [] },
  };
  return [
    ...exceptions,
    {
      ...caught,
      stacktrace: { frames: [caller, ...caught.stacktrace.frames] },
    },
  ];
}

/** Stable ids make a retry safe if the worker dies after a successful POST. */
export function forumErrorEnvelope(
  stage: Stage,
  entry: Entry,
): { id: string; body: string } {
  const isBoundary = entry.source === "addon_boundary";
  const id = createHash("sha256")
    .update(
      isBoundary
        ? `storm-forum-addon-boundary-v1:${stage}:${entry.boundary_id}:${String(entry.exception_date)}:${entry.filename}:${String(entry.line)}`
        : `storm-forum-addon-v2:${stage}:${String(entry.error_id)}:${String(entry.exception_date)}:${entry.filename}:${String(entry.line)}`,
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
    tags: {
      service: "storm-forum",
      location: `${entry.filename}:${String(entry.line)}`,
      ...(isBoundary
        ? {
            attribution: "boundary",
            operation: entry.entrypoint,
            origin: entry.origin,
            exception_class: entry.exception_class,
          }
        : { attribution: "error_log" }),
    },
    exception: { values: eventExceptions(entry) },
  };
  return {
    id,
    body: `${JSON.stringify({ event_id: id })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n`,
  };
}

function serializeCursor(cursor: CursorState): string {
  const hasBoundary =
    cursor.boundaryLastId !== undefined || cursor.boundaryAnchor !== undefined;
  return JSON.stringify(
    hasBoundary
      ? {
          lastId: cursor.lastId,
          anchor: cursor.anchor,
          boundaryLastId: cursor.boundaryLastId ?? null,
          boundaryAnchor: cursor.boundaryAnchor ?? null,
        }
      : { lastId: cursor.lastId, anchor: cursor.anchor },
  );
}

async function writeCursor(path: string, cursor: CursorState): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await Bun.write(temporary, serializeCursor(cursor));
  await rename(temporary, path);
}

function parseDsn(rawDsn: string): { endpoint: URL; key: string } {
  const dsn = new URL(rawDsn);
  const projectId = dsn.pathname.replace(/^\//u, "");
  if (
    !/^\d+$/u.test(projectId) ||
    dsn.username.length === 0 ||
    dsn.password.length > 0
  ) {
    throw new Error("Invalid forum Errors DSN");
  }
  return {
    endpoint: new URL(`/api/${projectId}/envelope/`, dsn.origin),
    key: dsn.username,
  };
}

function batchArgs(cursor: CursorState): string[] {
  return [
    "/opt/storm-forum/runtime/reportable-errors.php",
    "--after",
    String(cursor.lastId),
    ...(cursor.boundaryLastId == null
      ? []
      : ["--boundary-after", cursor.boundaryLastId]),
    ...(cursor.boundaryLastId != null && cursor.boundaryAnchor != null
      ? ["--boundary-anchor", cursor.boundaryAnchor]
      : []),
  ];
}

async function readBatchWithReset(
  run: Run,
  path: string,
  cursor: CursorState,
): Promise<{ batch: Batch; cursor: CursorState }> {
  let current = cursor;
  let batch = Batch.parse(lastJson(await run(batchArgs(current))));
  if (
    current.lastId > 0 &&
    (batch.latest < current.lastId || batch.anchor !== current.anchor)
  ) {
    // XenForo may truncate its error log and restart its auto-increment IDs.
    current = { ...current, lastId: 0, anchor: null };
    await writeCursor(path, current);
    batch = Batch.parse(lastJson(await run(batchArgs(current))));
  }
  return { batch, cursor: current };
}

async function deliverForumError(
  send: Send,
  target: { endpoint: URL; key: string },
  envelope: { id: string; body: string },
): Promise<void> {
  const response = await send(target.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${target.key}`,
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
}

function advanceCursor(cursor: CursorState, entry: Entry): CursorState {
  if (entry.source === "addon_boundary") {
    if (entry.boundary_id === cursor.boundaryLastId) {
      throw new Error("Forum error batch repeated boundary cursor");
    }
    return {
      ...cursor,
      boundaryLastId: entry.boundary_id,
      boundaryAnchor: entry.anchor,
    };
  }
  if (entry.error_id <= cursor.lastId) {
    throw new Error("Forum error batch is not ordered");
  }
  return { ...cursor, lastId: entry.error_id, anchor: entry.anchor };
}

function withBatchBoundaryLatest(
  cursor: CursorState,
  batch: Batch,
): CursorState | null {
  if (batch.boundary_latest === undefined) return null;
  const nextAnchor = batch.boundary_anchor ?? null;
  if (
    batch.boundary_latest === cursor.boundaryLastId &&
    nextAnchor === (cursor.boundaryAnchor ?? null)
  ) {
    return null;
  }
  return {
    ...cursor,
    boundaryLastId: batch.boundary_latest,
    boundaryAnchor: nextAnchor,
  };
}

export async function importForumErrors(options: {
  stage: Stage;
  dsn: string | undefined;
  cursorPath?: string;
  run?: Run;
  send?: Send;
}): Promise<void> {
  if (options.dsn === undefined || options.dsn.length === 0) return;
  const target = parseDsn(options.dsn);
  const path = options.cursorPath ?? CURSOR_PATH;
  const run = options.run ?? ((args) => runPhp(args, "/app/forum", 10_000));
  const send = options.send ?? fetch;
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
    await writeCursor(path, {
      lastId: latest.latest,
      anchor: latest.anchor,
      ...(latest.boundary_latest === undefined &&
      latest.boundary_anchor === undefined
        ? {}
        : {
            boundaryLastId: latest.boundary_latest ?? null,
            boundaryAnchor: latest.boundary_anchor ?? null,
          }),
    });
    return;
  }
  const initial = await readBatchWithReset(
    run,
    path,
    Cursor.parse(await file.json()),
  );
  const { batch } = initial;
  let { cursor } = initial;
  for (const entry of batch.errors) {
    const nextCursor = advanceCursor(cursor, entry);
    await deliverForumError(
      send,
      target,
      forumErrorEnvelope(options.stage, entry),
    );
    cursor = nextCursor;
    await writeCursor(path, cursor);
  }
  const trailing = withBatchBoundaryLatest(cursor, batch);
  if (trailing !== null) {
    await writeCursor(path, trailing);
  }
}
