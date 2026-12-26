import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { expect, test } from "vitest";
import { forumErrorEnvelope, importForumErrors } from "#src/error-import.ts";

const dsn = "http://publickey@localhost:7371/24";
const anchor = "a".repeat(64);
const row = {
  error_id: 8,
  exception_date: 1_700_000_000,
  filename: "src/addons/Storm/Forum/Service/Theme.php",
  line: 12,
  exceptions: [
    {
      type: "TypeError",
      message: "Unknown theme moss for player Steve, api_key=hunter2",
      frames: [
        {
          file: "src/XF/Mvc/Dispatcher.php",
          line: 362,
          function: String.raw`XF\Mvc\Dispatcher->dispatchClass`,
        },
        {
          file: "src/addons/Storm/Forum/Service/Theme.php",
          line: 12,
          function: String.raw`Storm\Forum\Service\Theme->select`,
        },
      ],
    },
  ],
  anchor,
};
const run = async (args: readonly string[]) =>
  args.includes("--latest")
    ? JSON.stringify({ latest: 7, anchor })
    : JSON.stringify({
        latest: 8,
        anchor,
        errors: args.at(-1) === "7" ? [row] : [],
      });
const success = async () => new Response(null, { status: 200 });
test("distinguishes reused IDs and timestamps when source locations differ", () => {
  const first = forumErrorEnvelope("prod", row).id;
  expect(
    forumErrorEnvelope("prod", { ...row, line: row.line + 1 }).id,
  ).not.toBe(first);
  expect(
    forumErrorEnvelope("prod", {
      ...row,
      filename: "src/addons/Storm/Forum/Other.php",
    }).id,
  ).not.toBe(first);
});
const resetRead = async (args: readonly string[]) =>
  JSON.stringify({
    latest: 8,
    anchor,
    errors: args.at(-1) === "0" ? [row] : [],
  });
function accepted(init: RequestInit): Response {
  if (typeof init.body !== "string")
    throw new TypeError("Expected envelope text");
  const match = /"event_id":"([a-f0-9]{32})"/u.exec(init.body);
  if (match?.[1] === undefined) throw new Error("Missing event ID");
  return Response.json({ id: match[1] });
}

test("initializes without backfill and retries rejected delivery with a stable id", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  const bodies: string[] = [];
  let fail = true;
  const send = async (_url: URL, init: RequestInit) => {
    if (typeof init.body !== "string")
      throw new TypeError("Expected envelope text");
    bodies.push(init.body);
    return fail ? new Response(null, { status: 503 }) : accepted(init);
  };
  try {
    await importForumErrors({ stage: "prod", dsn, cursorPath, run, send });
    expect(bodies).toHaveLength(0);
    await expect(
      importForumErrors({ stage: "prod", dsn, cursorPath, run, send }),
    ).rejects.toThrow("HTTP 503");
    fail = false;
    await importForumErrors({ stage: "prod", dsn, cursorPath, run, send });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 8, anchor });
    await importForumErrors({ stage: "prod", dsn, cursorPath, run, send });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toContain("request_state");
    expect(bodies[1]).not.toContain("user_id");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("refuses filenames outside the owned addon and oversized batches", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 0, anchor: null }));
    await expect(
      importForumErrors({
        stage: "prod",
        dsn,
        cursorPath,
        send: success,
        run: async () =>
          JSON.stringify({
            latest: 8,
            anchor: null,
            errors: [{ ...row, filename: "src/addons/Other/secret.php" }],
          }),
      }),
    ).rejects.toThrow();
    await expect(
      importForumErrors({
        stage: "prod",
        dsn,
        cursorPath,
        send: success,
        run: async () =>
          JSON.stringify({
            latest: 8,
            anchor: null,
            errors: Array.from({ length: 11 }, () => row),
          }),
      }),
    ).rejects.toThrow();
    await expect(
      importForumErrors({
        stage: "prod",
        dsn,
        cursorPath,
        run: async () =>
          JSON.stringify({ latest: 8, anchor: null, errors: [row] }),
        send: async () => Response.json({ id: "wrong" }),
      }),
    ).rejects.toThrow("receipt did not match");
    expect(await Bun.file(cursorPath).json()).toEqual({
      lastId: 0,
      anchor: null,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("drains bounded pages across repeated worker runs", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  const rows = Array.from({ length: 11 }, (_, index) => ({
    ...row,
    error_id: index + 1,
  }));
  let delivered = 0;
  const page = async (args: readonly string[]) => {
    const cursor = Number(args.at(-1));
    return JSON.stringify({
      latest: 11,
      anchor: cursor === 0 ? null : anchor,
      errors: rows.filter((entry) => entry.error_id > cursor).slice(0, 10),
    });
  };
  const send = async (_url: URL, init: RequestInit) => {
    delivered += 1;
    return accepted(init);
  };
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 0, anchor: null }));
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: page,
      send,
    });
    expect(delivered).toBe(10);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 10, anchor });
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: page,
      send,
    });
    expect(delivered).toBe(11);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 11, anchor });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recovers after XenForo truncates and restarts error IDs", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  let delivered = 0;
  const send = async (_url: URL, init: RequestInit) => {
    delivered += 1;
    return accepted(init);
  };
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 50, anchor }));
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: resetRead,
      send,
    });
    expect(delivered).toBe(1);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 8, anchor });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("replays after the old ID is reused even when the new maximum exceeds it", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  let delivered = 0;
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 7, anchor }));
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: async (args) =>
        JSON.stringify({
          latest: 100,
          anchor: args.at(-1) === "7" ? "b".repeat(64) : null,
          errors: args.at(-1) === "0" ? [row] : [],
        }),
      send: async (_url, init) => {
        delivered++;
        return accepted(init);
      },
    });
    expect(delivered).toBe(1);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 8, anchor });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const boundaryId = "1".repeat(32);
const boundaryAnchor = "c".repeat(64);
const boundaryEntry = {
  source: "addon_boundary" as const,
  boundary_id: boundaryId,
  exception_date: 1_700_000_050,
  filename: "src/addons/Storm/Forum/Mail/RequiredStartTlsTransport.php",
  line: 22,
  entrypoint: String.raw`Storm\Forum\Mail\RequiredStartTlsTransport::doHeloCommand`,
  origin: "addon" as const,
  exception_class: String.raw`Symfony\Component\Mailer\Exception\TransportException`,
  exceptions: [
    {
      type: "RuntimeException",
      message: "stream_socket_enable_crypto(): SSL: Connection reset by peer",
      frames: [{ file: null, line: 0, function: null }],
    },
    {
      type: String.raw`Symfony\Component\Mailer\Exception\TransportException`,
      message: "Unable to connect with STARTTLS, password=hunter2",
      frames: [
        {
          file: "src/vendor/symfony/mailer/Transport/Smtp/EsmtpTransport.php",
          line: 130,
          function: null,
        },
      ],
    },
  ],
  anchor: boundaryAnchor,
};

const EventSchema = z.object({
  tags: z.record(z.string(), z.string()),
  exception: z.object({
    values: z.array(
      z.object({
        type: z.string(),
        value: z.string(),
        stacktrace: z.object({
          frames: z.array(z.record(z.string(), z.unknown())),
        }),
      }),
    ),
  }),
});
function eventOf(envelope: { body: string }): z.infer<typeof EventSchema> {
  return EventSchema.parse(
    JSON.parse(envelope.body.trim().split("\n")[2] ?? ""),
  );
}

test("sends an error log entry with its message and stack, without credentials", () => {
  const event = eventOf(forumErrorEnvelope("prod", row));
  expect(event.tags).toEqual({
    service: "storm-forum",
    location: "src/addons/Storm/Forum/Service/Theme.php:12",
    attribution: "error_log",
  });
  expect(event.exception.values).toEqual([
    {
      type: "TypeError",
      value: "Unknown theme moss for player Steve, api_key=[REDACTED]",
      stacktrace: {
        frames: [
          {
            filename: "src/XF/Mvc/Dispatcher.php",
            lineno: 362,
            function: String.raw`XF\Mvc\Dispatcher->dispatchClass`,
            in_app: false,
          },
          {
            filename: "src/addons/Storm/Forum/Service/Theme.php",
            lineno: 12,
            function: String.raw`Storm\Forum\Service\Theme->select`,
            in_app: true,
          },
        ],
      },
    },
  ]);
});

test("builds deterministic envelopes with the cause chain of boundary errors", () => {
  const first = forumErrorEnvelope("prod", boundaryEntry);
  expect(
    forumErrorEnvelope("prod", {
      ...boundaryEntry,
      boundary_id: "2".repeat(32),
    }).id,
  ).not.toBe(first.id);
  expect(forumErrorEnvelope("beta", boundaryEntry).id).not.toBe(first.id);
  const event = eventOf(first);
  expect(event.tags).toEqual({
    service: "storm-forum",
    location: "src/addons/Storm/Forum/Mail/RequiredStartTlsTransport.php:22",
    attribution: "boundary",
    operation: String.raw`Storm\Forum\Mail\RequiredStartTlsTransport::doHeloCommand`,
    origin: "addon",
    exception_class: String.raw`Symfony\Component\Mailer\Exception\TransportException`,
  });
  const caller = {
    filename: "src/addons/Storm/Forum/Mail/RequiredStartTlsTransport.php",
    lineno: 22,
    function: String.raw`Storm\Forum\Mail\RequiredStartTlsTransport::doHeloCommand`,
    in_app: true,
  };
  expect(event.exception.values).toEqual([
    {
      type: "RuntimeException",
      value: "stream_socket_enable_crypto(): SSL: Connection reset by peer",
      stacktrace: { frames: [{ filename: "[internal]", in_app: false }] },
    },
    {
      type: String.raw`Symfony\Component\Mailer\Exception\TransportException`,
      value: "Unable to connect with STARTTLS, password=[REDACTED]",
      stacktrace: {
        frames: [
          caller,
          {
            filename:
              "src/vendor/symfony/mailer/Transport/Smtp/EsmtpTransport.php",
            lineno: 130,
            in_app: false,
          },
        ],
      },
    },
  ]);
  // A record from before messages were kept still says what failed and where.
  const older = eventOf(
    forumErrorEnvelope("prod", { ...boundaryEntry, exceptions: [] }),
  );
  expect(older.exception.values).toEqual([
    {
      type: String.raw`Symfony\Component\Mailer\Exception\TransportException`,
      value: "The forum recorded this error before it kept messages",
      stacktrace: { frames: [caller] },
    },
  ]);
});

test("imports wrapped boundary errors, retries safely, and advances deduplicated cursor", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  const seenArgs: (readonly string[])[] = [];
  const bodies: string[] = [];
  const nextBoundaryId = "2".repeat(32);
  const nextBoundaryAnchor = "d".repeat(64);
  const dedupedBoundaryId = "3".repeat(32);
  const dedupedBoundaryAnchor = "e".repeat(64);
  let failSecond = true;

  const runner = async (args: readonly string[]) => {
    seenArgs.push(args);
    if (args.includes("--latest")) {
      return JSON.stringify({
        latest: 7,
        anchor,
        boundary_latest: null,
        boundary_anchor: null,
      });
    }
    const afterIndex = args.indexOf("--after");
    const after = afterIndex === -1 ? "0" : args[afterIndex + 1];
    const boundaryAfterIndex = args.indexOf("--boundary-after");
    const boundaryAfter =
      boundaryAfterIndex === -1 ? null : args[boundaryAfterIndex + 1];
    if (after === "7" && boundaryAfter === null) {
      return JSON.stringify({
        latest: 8,
        anchor,
        boundary_latest: boundaryId,
        boundary_anchor: boundaryAnchor,
        errors: [row, boundaryEntry],
      });
    }
    if (after === "8" && boundaryAfter === null) {
      return JSON.stringify({
        latest: 8,
        anchor,
        boundary_latest: boundaryId,
        boundary_anchor: boundaryAnchor,
        errors: [boundaryEntry],
      });
    }
    if (after === "8" && boundaryAfter === boundaryId) {
      return JSON.stringify({
        latest: 8,
        anchor,
        boundary_latest: dedupedBoundaryId,
        boundary_anchor: dedupedBoundaryAnchor,
        errors: [
          {
            ...boundaryEntry,
            boundary_id: nextBoundaryId,
            anchor: nextBoundaryAnchor,
          },
        ],
      });
    }
    return JSON.stringify({
      latest: 8,
      anchor,
      boundary_latest: dedupedBoundaryId,
      boundary_anchor: dedupedBoundaryAnchor,
      errors: [],
    });
  };

  const send = async (_url: URL, init: RequestInit) => {
    if (typeof init.body !== "string")
      throw new TypeError("Expected envelope text");
    bodies.push(init.body);
    if (failSecond && bodies.length === 2) {
      return new Response(null, { status: 503 });
    }
    return accepted(init);
  };

  try {
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: runner,
      send,
    });
    expect(await Bun.file(cursorPath).json()).toEqual({
      lastId: 7,
      anchor,
      boundaryLastId: null,
      boundaryAnchor: null,
    });

    await expect(
      importForumErrors({ stage: "prod", dsn, cursorPath, run: runner, send }),
    ).rejects.toThrow("HTTP 503");
    expect(await Bun.file(cursorPath).json()).toEqual({
      lastId: 8,
      anchor,
      boundaryLastId: null,
      boundaryAnchor: null,
    });

    failSecond = false;
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: runner,
      send,
    });
    expect(bodies[1]).toBe(bodies[2]);
    expect(await Bun.file(cursorPath).json()).toEqual({
      lastId: 8,
      anchor,
      boundaryLastId: boundaryId,
      boundaryAnchor,
    });

    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: runner,
      send,
    });
    expect(seenArgs.at(-1)).toContain("--boundary-after");
    expect(seenArgs.at(-1)).toContain(boundaryId);
    expect(seenArgs.at(-1)).toContain("--boundary-anchor");
    expect(seenArgs.at(-1)).toContain(boundaryAnchor);
    expect(await Bun.file(cursorPath).json()).toEqual({
      lastId: 8,
      anchor,
      boundaryLastId: dedupedBoundaryId,
      boundaryAnchor: dedupedBoundaryAnchor,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects unsafe boundary payloads and keeps boundary cursor across xf_error_log reset", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  try {
    await Bun.write(
      cursorPath,
      JSON.stringify({
        lastId: 0,
        anchor: null,
        boundaryLastId: null,
        boundaryAnchor: null,
      }),
    );
    for (const badEntry of [
      { ...boundaryEntry, filename: "src/XF/Mail/Mailer.php" },
      {
        ...boundaryEntry,
        entrypoint: String.raw`Storm\Forum\Evil::run secret=1`,
      },
      { ...boundaryEntry, exception_class: "RuntimeException: leaked" },
      { ...boundaryEntry, message: "leaked user text" },
      { ...boundaryEntry, trace_string: "leaked trace" },
    ]) {
      await expect(
        importForumErrors({
          stage: "prod",
          dsn,
          cursorPath,
          send: success,
          run: async () =>
            JSON.stringify({
              latest: 1,
              anchor: null,
              boundary_latest: boundaryId,
              boundary_anchor: boundaryAnchor,
              errors: [badEntry],
            }),
        }),
      ).rejects.toThrow();
    }

    await Bun.write(
      cursorPath,
      JSON.stringify({
        lastId: 50,
        anchor,
        boundaryLastId: boundaryId,
        boundaryAnchor,
      }),
    );
    let delivered = 0;
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: async (args) => {
        const afterIndex = args.indexOf("--after");
        const after = afterIndex === -1 ? "0" : args[afterIndex + 1];
        return JSON.stringify({
          latest: 8,
          anchor,
          boundary_latest: boundaryId,
          boundary_anchor: boundaryAnchor,
          errors: after === "0" ? [row] : [],
        });
      },
      send: async (_url, init) => {
        delivered += 1;
        return accepted(init);
      },
    });
    expect(delivered).toBe(1);
    expect(await Bun.file(cursorPath).json()).toEqual({
      lastId: 8,
      anchor,
      boundaryLastId: boundaryId,
      boundaryAnchor,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
