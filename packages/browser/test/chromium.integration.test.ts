import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { BrowserManager } from "#core/manager.ts";
import { diffImages } from "#engine/diff-image.ts";

const ProbeSchema = z.object({
  cookie: z.string(),
  ls: z.string().nullable(),
  wd: z.boolean(),
  ua: z.string(),
});

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  return { server, port };
}

describe("blocked hosts in real Chromium", () => {
  it("fails redirects and page requests to a blocked site, and nothing else", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "browser-block-"));
    let privateHits = 0;
    const own = await listen((_req, res) => {
      privateHits += 1;
      res.setHeader("access-control-allow-origin", "*");
      res.end("private");
    });
    const site = await listen((req, res) => {
      if (req.url === "/away") {
        res.writeHead(302, {
          location: `http://127.0.0.1:${String(own.port)}/`,
        });
      }
      res.end("<title>open</title>");
    });
    const manager = new BrowserManager({
      profilesDir: path.join(tmpDir, "profiles"),
      extensionsDir: path.join(tmpDir, "extensions"),
      browsersDir: path.join(tmpDir, "browsers"),
      recordingsDir: path.join(tmpDir, "recordings"),
      reportsDir: path.join(tmpDir, "reports"),
      navigationPolicy: {
        allowedDomains: ["*"],
        allowFileScheme: false,
        blockedLoopbackPorts: [own.port],
      },
    });
    await manager.init();
    try {
      const base = `http://127.0.0.1:${String(site.port)}`;
      const session = await manager.createSession("local", {
        engine: "chromium",
        extensions: false,
        headed: false,
        humanize: false,
        recordVideo: false,
      });
      const tab = await manager.openTab("local", {
        sessionId: session.id,
        url: `${base}/`,
        waitUntil: "domcontentloaded",
        timeoutMs: 15_000,
      });
      const outcome = await manager.evaluate("local", {
        tabId: tab.id,
        expression: `Promise.all(["${base}/", "http://127.0.0.1:${String(own.port)}/", "http://localhost:${String(own.port)}/", "${base}/away"].map((url) => fetch(url).then(() => "ok", () => "blocked")))`,
        timeoutMs: 10_000,
      });
      expect(JSON.stringify(outcome.result)).toContain(
        '["ok","blocked","blocked","blocked"]',
      );
      expect(privateHits).toBe(0);
    } finally {
      await manager.shutdown();
      own.server.close();
      site.server.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("BrowserManager real Chromium integration", () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let manager: BrowserManager;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "browser-int-"));
    server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><title>Fixture ${req.url ?? "/"}</title></head>
<body>
  <main>
    <h1>Hello ${req.url ?? "/"}</h1>
    <button id="btn" onclick="document.querySelector('#out').textContent='clicked'">Submit</button>
    <input aria-label="Username" id="user" />
    <div id="out">idle</div>
    <div id="init-seen"></div>
  </main>
  <script>document.querySelector('#init-seen').textContent = window.__earlyInitRan || 'missing';</script>
</body>
</html>`);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${String(port)}`;

    manager = new BrowserManager({
      profilesDir: path.join(tmpDir, "profiles"),
      extensionsDir: path.join(tmpDir, "extensions"),
      browsersDir: path.join(tmpDir, "browsers"),
      recordingsDir: path.join(tmpDir, "recordings"),
      reportsDir: path.join(tmpDir, "reports"),
    });
    await manager.init();
  }, 30_000);

  afterAll(async () => {
    await manager.shutdown();
    server.close();
    await rm(tmpDir, { recursive: true, force: true });
  }, 30_000);

  it("isolates cookies and localStorage across 10 concurrent BrowserContexts in 1 shared Chrome", async () => {
    const sessions = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        manager.createSession("local", {
          agentId: `agent-${String(i)}`,
          engine: "chromium",
          extensions: false,
          headed: false,
          humanize: false,
          recordVideo: false,
          colorScheme: i % 2 === 0 ? "dark" : "light",
        }),
      ),
    );
    const tabs = await Promise.all(
      sessions.map((s, i) =>
        manager.openTab("local", {
          sessionId: s.id,
          url: `${baseUrl}/agent-${String(i)}`,
          waitUntil: "domcontentloaded",
          timeoutMs: 15_000,
        }),
      ),
    );

    await Promise.all(
      tabs.map((tab, i) =>
        manager.evaluate("local", {
          tabId: tab.id,
          expression: `(() => { document.cookie = 'a=${String(i)}; path=/'; localStorage.setItem('a', '${String(i)}'); return true; })()`,
          timeoutMs: 10_000,
        }),
      ),
    );

    const observations = await Promise.all(
      tabs.map((tab) =>
        manager.evaluate("local", {
          tabId: tab.id,
          expression: `({ cookie: document.cookie, ls: localStorage.getItem('a'), wd: navigator.webdriver, ua: navigator.userAgent })`,
          timeoutMs: 10_000,
        }),
      ),
    );

    const parsed = observations.map((o) => ProbeSchema.parse(o.result));
    expect(new Set(parsed.map((p) => p.cookie)).size).toBe(10);
    expect(new Set(parsed.map((p) => p.ls)).size).toBe(10);
    for (const p of parsed) {
      expect(p.wd).toBe(false);
      expect(p.ua).not.toContain("HeadlessChrome");
    }

    const tab0 = tabs[0];
    if (tab0 === undefined) throw new Error("missing tab 0");
    const beforeShot = await manager.screenshot("local", {
      tabId: tab0.id,
      fullPage: false,
      format: "png",
      timeoutMs: 15_000,
    });
    const snap1 = await manager.snapshot("local", {
      tabId: tab0.id,
      interactive: true,
      diff: false,
      maxChars: 16_000,
    });
    const submitNode = snap1.nodes.find(
      (n) => n.role === "button" && n.name === "Submit",
    );
    expect(submitNode).toBeDefined();

    await manager.action("local", {
      tabId: tab0.id,
      kind: "click",
      ref: submitNode?.ref,
      timeoutMs: 10_000,
      force: false,
    });

    const afterText = await manager.getText("local", tab0.id);
    expect(afterText.text).toContain("clicked");

    const afterShot = await manager.screenshot("local", {
      tabId: tab0.id,
      fullPage: false,
      format: "png",
      timeoutMs: 15_000,
    });
    const diff = await diffImages(
      Buffer.from(beforeShot.dataBase64, "base64"),
      Buffer.from(afterShot.dataBase64, "base64"),
    );
    expect(diff.changedPixels).toBeGreaterThan(0);

    for (const s of sessions) {
      await manager.revokeSession("local", s.id);
    }
    const status = await manager.status("local");
    expect(status.sessions).toHaveLength(0);
  }, 60_000);

  it("executes openTab initScript before page scripts on initial navigation (AI-374)", async () => {
    const session = await manager.createSession("temporal", {
      engine: "chromium",
      extensions: false,
      headed: false,
      humanize: false,
      recordVideo: false,
    });
    const tab = await manager.openTab("temporal", {
      sessionId: session.id,
      url: `${baseUrl}/turnstile-race`,
      initScript: "window.__earlyInitRan = 'before-page-scripts';",
      waitUntil: "domcontentloaded",
      timeoutMs: 15_000,
    });
    const observed = await manager.evaluate("temporal", {
      tabId: tab.id,
      expression:
        "({ prop: window.__earlyInitRan, dom: document.querySelector('#init-seen')?.textContent })",
      timeoutMs: 5000,
    });
    expect(observed.result).toEqual({
      prop: "before-page-scripts",
      dom: "before-page-scripts",
    });
    await manager.revokeSession("temporal", session.id);
  }, 30_000);
});
