import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { z } from "zod";

const CLI_ENTRY = fileURLToPath(
  new URL("../../../src/index.ts", import.meta.url),
);
const SAMPLE_ID = "11111111-1111-4111-8111-111111111111";

const SAMPLE_SUMMARY = {
  id: SAMPLE_ID,
  clientId: "alert-dashboard",
  protocol: "http",
  rfcMessageId: "<msg-1@sjer.red>",
  mailFrom: "alerts@sjer.red",
  recipients: ["ops@sjer.red"],
  fromHeader: "Hub Alerts <alerts@sjer.red>",
  toHeader: "ops@sjer.red",
  subject: "Disk space warning",
  tag: "ops-alert",
  sizeBytes: 512,
  status: "failed",
  attemptCount: 1,
  nextAttemptAt: "2026-12-26T12:00:00.000Z",
  createdAt: "2026-12-26T11:55:00.000Z",
  updatedAt: "2026-12-26T11:56:00.000Z",
  sentAt: null,
  failedAt: "2026-12-26T11:56:00.000Z",
  lastSmtpCode: 550,
  lastSmtpResponse: "550 Bad mailbox",
  lastError: "Bad mailbox",
};

const SAMPLE_DETAIL = {
  ...SAMPLE_SUMMARY,
  idempotencyKey: "idem-1",
  plainBody: "Disk usage at 95%",
  htmlBody: null,
  headers: { subject: "Disk space warning" },
  attempts: [
    {
      id: 1,
      attemptNumber: 1,
      startedAt: "2026-12-26T11:55:01.000Z",
      finishedAt: "2026-12-26T11:55:02.000Z",
      durationMs: 42,
      outcome: "permanent_error",
      smtpCode: 550,
      smtpResponse: "550 Bad mailbox",
      error: "Bad mailbox",
    },
  ],
};

function okTrpc(payload: unknown): Response {
  return Response.json({ result: { data: payload } });
}

function errTrpc(status: number, code: string, msg: string): Response {
  const payload = {
    error: { code: -32_603, data: { code, httpStatus: status }, message: msg },
  };
  return Response.json(payload, { status });
}

async function execMailCli(argv: readonly string[], serverOrigin?: string) {
  const cmd = ["bun", CLI_ENTRY, "mail", ...argv];
  if (serverOrigin !== undefined) cmd.push("--url", serverOrigin);
  const proc = Bun.spawn(cmd, {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
  });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  return { exitCode, out, err };
}

describe("toolkit mail", () => {
  test("prints help for --help", async () => {
    const res = await execMailCli(["--help"]);
    expect(res.exitCode).toBe(0);
    expect(res.out).toContain("toolkit mail list");
    expect(res.out).toContain("toolkit mail cancel");
  });

  test("list passes filters and formats JSON and text output", async () => {
    const seenUrls: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        seenUrls.push(req.url);
        return okTrpc({ items: [SAMPLE_SUMMARY], total: 3 });
      },
    });
    try {
      const jsonRes = await execMailCli(
        [
          "list",
          "--status",
          "failed",
          "--client",
          "alert-dashboard",
          "--tag",
          "ops-alert",
          "--q",
          "Disk",
          "--limit",
          "10",
          "--offset",
          "0",
          "--json",
        ],
        server.url.origin,
      );
      expect(jsonRes).toMatchObject({ exitCode: 0, err: "" });
      expect(JSON.parse(jsonRes.out)).toEqual({
        items: [SAMPLE_SUMMARY],
        total: 3,
      });
      expect(seenUrls[0]).toBe(
        `${server.url.origin}/trpc/messages.list?input=${encodeURIComponent(
          JSON.stringify({
            status: "failed",
            clientId: "alert-dashboard",
            tag: "ops-alert",
            q: "Disk",
            limit: 10,
            offset: 0,
          }),
        )}`,
      );

      const textRes = await execMailCli(["list"], server.url.origin);
      expect(textRes.exitCode).toBe(0);
      expect(textRes.out).toContain("FAILED");
      expect(textRes.out).toContain("Disk space warning");
      expect(textRes.out).toContain("Showing 1 of 3 messages.");
    } finally {
      await server.stop(true);
    }
  });

  test("show fetches detail and surfaces 404 errors", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const parsed = new URL(req.url);
        const raw: unknown = JSON.parse(
          parsed.searchParams.get("input") ?? "{}",
        );
        const input = z.object({ id: z.string().optional() }).parse(raw);
        return input.id === SAMPLE_ID
          ? okTrpc(SAMPLE_DETAIL)
          : errTrpc(404, "NOT_FOUND", "Message not found");
      },
    });
    try {
      const jsonRes = await execMailCli(
        ["show", SAMPLE_ID, "--json"],
        server.url.origin,
      );
      expect(jsonRes).toMatchObject({ exitCode: 0, err: "" });
      expect(JSON.parse(jsonRes.out)).toEqual(SAMPLE_DETAIL);

      const textRes = await execMailCli(["show", SAMPLE_ID], server.url.origin);
      expect(textRes.exitCode).toBe(0);
      expect(textRes.out).toContain("attempts (1):");
      expect(textRes.out).toContain("#1 permanent_error (42ms) smtp=550");

      const missing = await execMailCli(["show", "missing"], server.url.origin);
      expect(missing.exitCode).toBe(1);
      expect(missing.err).toContain("Mail API returned 404");
    } finally {
      await server.stop(true);
    }
  });

  test("retry and cancel invoke tRPC mutations with expected payloads", async () => {
    const calls: { path: string; body: unknown }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const parsed = new URL(req.url);
        const body: unknown = await req.json();
        calls.push({ path: parsed.pathname, body });
        if (parsed.pathname === "/trpc/messages.retry") {
          return okTrpc({ message: { ...SAMPLE_DETAIL, status: "queued" } });
        }
        if (parsed.pathname === "/trpc/messages.cancel") {
          return okTrpc({
            message: {
              ...SAMPLE_DETAIL,
              status: "failed",
              lastError: "Cancelled by operator: Duplicate",
            },
          });
        }
        return errTrpc(404, "NOT_FOUND", "Unknown route");
      },
    });
    try {
      const retryRes = await execMailCli(
        ["retry", SAMPLE_ID, "--json"],
        server.url.origin,
      );
      expect(retryRes).toMatchObject({ exitCode: 0, err: "" });
      expect(JSON.parse(retryRes.out)).toMatchObject({
        message: { id: SAMPLE_ID, status: "queued" },
      });

      const cancelRes = await execMailCli(
        ["cancel", SAMPLE_ID, "--reason", "Duplicate"],
        server.url.origin,
      );
      expect(cancelRes.exitCode).toBe(0);
      expect(cancelRes.out).toContain(`Cancelled message ${SAMPLE_ID}`);
      expect(cancelRes.out).toContain("Cancelled by operator: Duplicate");

      expect(calls).toEqual([
        { path: "/trpc/messages.retry", body: { id: SAMPLE_ID } },
        {
          path: "/trpc/messages.cancel",
          body: { id: SAMPLE_ID, reason: "Duplicate" },
        },
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("rejects unknown subcommands", async () => {
    const res = await execMailCli(["bogus"]);
    expect(res.exitCode).toBe(1);
    expect(res.err).toContain("Unknown mail subcommand: bogus");
  });
});
