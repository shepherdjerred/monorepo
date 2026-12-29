import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { matchesBuiltClient } from "./ports.ts";

test("readiness requires this exact built client with its fixture release rendered", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "audit-release-"));
  const index = path.join(root, "client/dist/client/index.html");
  const raw =
    '<meta name="console-release" content="__CONSOLE_RELEASE__" /><script src="/assets/expected.js"></script>';
  const rendered = raw.replace("__CONSOLE_RELEASE__", "console-audit");
  let body = raw;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(body),
  });
  const check = () => matchesBuiltClient(server.url.origin, root, "client");
  try {
    await Bun.write(index, raw, { createPath: true });
    await expect(check()).resolves.toMatchObject({ ok: false });
    body = rendered;
    await expect(check()).resolves.toEqual({ ok: true });
    body = rendered.replace("console-audit", "wrong-release");
    await expect(check()).resolves.toMatchObject({ ok: false });
    body = rendered.replace("expected.js", "stale.js");
    await expect(check()).resolves.toMatchObject({ ok: false });
    body = "<title>Legacy console</title>";
    await Bun.write(index, body);
    await expect(check()).resolves.toEqual({ ok: true });
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});
