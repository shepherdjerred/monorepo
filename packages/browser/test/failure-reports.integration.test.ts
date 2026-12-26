import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ScopeName } from "#contract/schemas.ts";
import { BrowserManager } from "#core/manager.ts";

const PAGES: Readonly<Record<string, string>> = {
  "/reply": `<meta http-equiv="Content-Security-Policy" content="img-src 'none'"><title>Reply</title><img src="/blocked.png?token=s3cret"><h1>Prove your humanity</h1><input id="box">
    <button id="save" disabled>Save</button>
    <script>fetch("/missing?token=s3cret");</script>`,
  // Reddit keeps its login form inside a shadow root.
  "/login": `<title>Sign in</title><div id="host"></div><script>
    document.querySelector("#host").attachShadow({ mode: "open" }).innerHTML = '<input type="password" value="hunter2">';
  </script>`,
  "/covered": `<title>Covered</title><div style="position:relative;width:200px;height:40px"><button id="under">Under</button><div style="position:absolute;inset:0;background:#ccc"></div></div>`,
  "/two-step": `<title>Two-step</title><input name="code" value="123456">`,
  "/address": `<title>Address</title><input name="postcode" value="98101">`,
};

async function startFixtureServer() {
  const server = http.createServer((request, response) => {
    const page = PAGES[request.url?.split("?", 1)[0] ?? ""];
    response.writeHead(page === undefined ? 404 : 200, {
      "content-type": "text/html",
    });
    response.end(page ?? "missing");
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The fixture server has no port");
  }
  return { server, baseUrl: `http://127.0.0.1:${String(address.port)}` };
}

describe("failure reports with real Chromium", () => {
  let directory: string;
  let server: http.Server;
  let baseUrl: string;
  let manager: BrowserManager;
  const saveErrors: unknown[] = [];

  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "browser-reports-int-"));
    ({ server, baseUrl } = await startFixtureServer());
    manager = new BrowserManager({
      profilesDir: path.join(directory, "profiles"),
      extensionsDir: path.join(directory, "extensions"),
      browsersDir: path.join(directory, "browsers"),
      recordingsDir: path.join(directory, "recordings"),
      reportsDir: path.join(directory, "reports"),
      onReportSaveError: (error) => saveErrors.push(error),
    });
    await manager.init();
  }, 30_000);

  afterAll(async () => {
    await manager.shutdown();
    server.close();
    await rm(directory, { recursive: true, force: true });
    expect(saveErrors).toEqual([]);
  }, 30_000);

  const open = async (route: string, scope: ScopeName = "local") => {
    const session = await manager.createSession(scope, {
      engine: "chromium",
      extensions: false,
      headed: false,
      humanize: false,
      recordVideo: false,
    });
    return await manager.openTab(scope, {
      sessionId: session.id,
      url: `${baseUrl}${route}`,
      waitUntil: "load",
      timeoutMs: 10_000,
    });
  };
  const newest = async (tabId: string) => {
    const [summary] = await manager.reports.list("local", { limit: 1 });
    if (summary === undefined) throw new Error("No report was saved");
    const detail = await manager.reports.get("local", summary.id);
    expect(detail.report.tabId).toBe(tabId);
    return detail;
  };

  it("saves what led to a failed action, even when the tab closes at once", async () => {
    const tab = await open("/reply?draft=s3cret");
    await manager.action("local", {
      tabId: tab.id,
      kind: "fill",
      selector: "#box",
      text: "hunter2",
      timeoutMs: 5000,
      force: false,
    });
    await expect(
      manager.action("local", {
        tabId: tab.id,
        kind: "click",
        selector: "#save",
        timeoutMs: 500,
        force: false,
      }),
    ).rejects.toThrow();
    await manager.closeTab("local", tab.id);

    const { report, screenshotBase64 } = await newest(tab.id);
    expect(report).toMatchObject({
      source: "browser",
      url: `${baseUrl}/reply`,
      title: "Reply",
      screenshot: { status: "saved" },
    });
    expect(report.reason).toMatch(/^click #save: /u);
    expect(report.steps.map(({ step, ok }) => [step, ok])).toEqual([
      [`open ${baseUrl}/reply`, true],
      ["fill #box", true],
      ["click #save", false],
    ]);
    expect(report.failedRequests).toContainEqual(
      expect.objectContaining({ url: `${baseUrl}/missing`, status: 404 }),
    );
    expect(report.browserErrors).toEqual([
      expect.objectContaining({
        message: expect.stringContaining(`${baseUrl}/blocked.png`),
      }),
    ]);
    expect(JSON.stringify(report)).not.toMatch(/hunter2|s3cret/u);
    // A JPEG starts with these bytes.
    expect(
      Buffer.from(screenshotBase64 ?? "", "base64").toString("hex"),
    ).toMatch(/^ffd8ff/u);
  }, 30_000);

  it("keeps no picture of a page that shows a password field", async () => {
    const tab = await open("/login");
    await manager.reports.create("local", {
      tabId: tab.id,
      reason: "signed out",
    });
    const { report, screenshotBase64 } = await newest(tab.id);
    expect(report).toMatchObject({ source: "caller", reason: "signed out" });
    expect(report.screenshot.status).toBe("withheld");
    expect(screenshotBase64).toBeNull();
  }, 30_000);

  it("saves a retryable refusal only when the retry fails too", async () => {
    const tab = await open("/covered");
    await manager.accessibilitySnapshot("local", { tabId: tab.id });
    const reports = async () => {
      const all = await manager.reports.list("local", { limit: 200 });
      return all.filter((report) => report.url === `${baseUrl}/covered`);
    };
    const click = async () => {
      await expect(
        manager.action("local", {
          tabId: tab.id,
          kind: "click",
          selector: "#under",
          timeoutMs: 2000,
          force: false,
        }),
      ).rejects.toMatchObject({ retryable: true });
      await manager.reports.settle(tab.id);
    };
    await click();
    expect(await reports()).toEqual([]);
    await click();
    expect(await reports()).toHaveLength(1);
  }, 30_000);

  it.each([
    ["/two-step", "withheld"],
    ["/address", "saved"],
  ])(
    "pictures %s only without a login code: %s",
    async (route, status) => {
      const tab = await open(route);
      await manager.reports.create("local", { tabId: tab.id, reason: "stuck" });
      const { report } = await newest(tab.id);
      expect(report.screenshot.status).toBe(status);
    },
    30_000,
  );

  it("saves nothing when the address itself is refused", async () => {
    const tab = await open("/reply");
    const before = await manager.reports.list("local", { limit: 200 });
    await expect(
      manager.navigate("local", {
        tabId: tab.id,
        url: "file:///etc/hosts",
        waitUntil: "load",
        timeoutMs: 5000,
      }),
    ).rejects.toThrow("file://");
    await manager.closeTab("local", tab.id);
    expect(await manager.reports.list("local", { limit: 200 })).toEqual(before);
  }, 30_000);

  it("reports a page that never opened", async () => {
    const session = await manager.createSession("local", {
      engine: "chromium",
      extensions: false,
      headed: false,
      humanize: false,
      recordVideo: false,
    });
    await expect(
      manager.openTab("local", {
        sessionId: session.id,
        url: "http://127.0.0.1:1/?token=s3cret",
        waitUntil: "load",
        timeoutMs: 5000,
      }),
    ).rejects.toThrow("ERR_");
    const [summary] = await manager.reports.list("local", { limit: 1 });
    expect(summary?.reason).toMatch(/^open http:\/\/127\.0\.0\.1:1\/: .*ERR_/u);
    expect(JSON.stringify(summary)).not.toContain("s3cret");
  }, 30_000);

  it("shows a scope only its own reports, and Hub all of them", async () => {
    const tab = await open("/reply", "temporal");
    const id = await manager.reports.create("temporal", {
      tabId: tab.id,
      reason: "human check",
    });
    if (id === null) throw new Error("No report was saved");
    const visible = async (scope: ScopeName) => {
      const reports = await manager.reports.list(scope, { limit: 200 });
      return reports.some((report) => report.id === id);
    };
    expect(await visible("temporal")).toBe(true);
    expect(await visible("hub")).toBe(true);
    expect(await visible("streambot")).toBe(false);
    await expect(manager.reports.get("streambot", id)).rejects.toThrow(
      "not found",
    );
    await expect(
      manager.reports.create("hub", { tabId: tab.id, reason: "no" }),
    ).rejects.toThrow("not permitted");
    await expect(manager.reports.list("device", { limit: 1 })).rejects.toThrow(
      "not permitted",
    );
  }, 30_000);
});
