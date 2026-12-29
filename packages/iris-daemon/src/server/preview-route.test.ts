import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { createIrisApp } from "#src/server/app.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

async function withIsolatedPreviewServer(
  run: (
    app: ReturnType<typeof createIrisApp>,
    store: FileSqliteSessionStore,
  ) => Promise<void>,
): Promise<void> {
  const irisHome = await mkdtemp(path.join(os.tmpdir(), "iris-html-preview-"));
  const cfg = await loadDaemonConfig({ irisHome, fixtureMode: true });
  await ensureIrisDirectories(cfg);
  const store = new FileSqliteSessionStore(cfg);
  await store.initialize();
  const app = createIrisApp({
    config: cfg,
    store,
    runner: new FreeHandGatewayRunner({
      config: cfg,
      store,
      target: new LocalJobsSeatbeltTarget(cfg),
    }),
    broker: new ApprovalBroker({ config: cfg, store }),
  });
  try {
    await run(app, store);
  } finally {
    store.close();
    await rm(irisHome, { recursive: true, force: true });
  }
}

describe("GET /api/previews/:sessionId/:filename", () => {
  test("serves HTML with opaque-origin sandbox CSP while keeping /api/attachments download-only", async () => {
    await withIsolatedPreviewServer(async (app, store) => {
      const saved = await store.writeAttachment(
        "home",
        "pendulum.html",
        new TextEncoder().encode("<!doctype html><html><body>hi</body></html>"),
      );
      const filename = saved.blobRef.replace(/^attachments\//u, "");

      const previewRes = await app.request(
        `http://localhost/api/previews/home/${encodeURIComponent(filename)}`,
      );
      expect(previewRes.status).toBe(200);
      expect(previewRes.headers.get("content-type")).toBe(
        "text/html; charset=utf-8",
      );
      const csp = previewRes.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("sandbox allow-scripts");
      expect(csp).not.toContain("allow-same-origin");
      expect(csp).toContain("connect-src 'none'");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(previewRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(previewRes.headers.get("cross-origin-resource-policy")).toBe(
        "same-origin",
      );
      expect(previewRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(await previewRes.text()).toContain("<body>hi</body>");

      const rawRes = await app.request(
        `http://localhost/api/attachments/home/${encodeURIComponent(filename)}`,
      );
      expect(rawRes.status).toBe(200);
      expect(rawRes.headers.get("content-disposition")).toContain("attachment");
      expect(rawRes.headers.get("content-security-policy")).toBe(
        "default-src 'none'",
      );
    });
  });

  test("rejects non-HTML attachments and unknown sessions", async () => {
    await withIsolatedPreviewServer(async (app, store) => {
      const saved = await store.writeAttachment(
        "home",
        "notes.txt",
        new TextEncoder().encode("plain text"),
      );
      const filename = saved.blobRef.replace(/^attachments\//u, "");

      const nonHtml = await app.request(
        `http://localhost/api/previews/home/${encodeURIComponent(filename)}`,
      );
      expect(nonHtml.status).toBe(415);

      const missingSession = await app.request(
        `http://localhost/api/previews/nonexistent/${encodeURIComponent(filename)}`,
      );
      expect(missingSession.status).toBe(404);
    });
  });
});
