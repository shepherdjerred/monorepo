import { expect, test } from "vitest";
import { createConsoleServer } from "./server.ts";

test("console server startup sends a fire-and-forget Errors check-in when DSN and release are set", async () => {
  const received: { path: string; auth: string | null; body: unknown }[] = [];
  let resolveCheckIn: (() => void) | undefined;
  const checkInArrived = new Promise<void>((resolve) => {
    resolveCheckIn = resolve;
  });

  const errorsMock = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/9/check-ins") {
        received.push({
          path: url.pathname,
          auth: request.headers.get("X-Sentry-Auth"),
          body: await request.json(),
        });
        resolveCheckIn?.();
        return Response.json({ ok: true }, { status: 201 });
      }
      return new Response("{}", { status: 200 });
    },
  });

  const server = createConsoleServer({
    name: "demo-console",
    port: 0,
    errorReporting: {
      dsn: `http://pubcheck@127.0.0.1:${String(errorsMock.port)}/9`,
      environment: "production",
      release: "2026.12.26-rc1",
    },
  });

  try {
    server.start({ handleSignals: false });
    await Promise.race([
      checkInArrived,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("Timed out waiting for check-in")),
          3000,
        ),
      ),
    ]);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      path: "/api/9/check-ins",
      auth: "Sentry sentry_version=7, sentry_key=pubcheck",
      body: {
        component: "demo-console",
        release: "2026.12.26-rc1",
        environment: "production",
      },
    });
  } finally {
    await server.stop();
    await errorsMock.stop();
  }
});
