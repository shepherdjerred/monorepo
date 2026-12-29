import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type ResolveVaultFieldRequest,
  ResolveVaultFieldRequestSchema,
} from "#contract/secret-fill-schemas.ts";
import { BrowserManager } from "#core/manager.ts";
import { resolveBrowserPaths } from "#protocol/paths.ts";

type TestFixture = {
  readonly tmpDir: string;
  readonly fillServer: ReturnType<typeof Bun.serve>;
  readonly merchantServer: ReturnType<typeof Bun.serve>;
  readonly pspServer: ReturnType<typeof Bun.serve>;
  readonly manager: BrowserManager;
  readonly submittedPayloads: Record<string, string>[];
  readonly vaultResolveLog: ResolveVaultFieldRequest[];
};

const FIXTURE_VALUES: Readonly<
  Record<string, { readonly value: string; readonly sensitive: boolean }>
> = {
  username: { value: "jerred@example.com", sensitive: false },
  password: { value: "UltraSecretPass#2026!", sensitive: true },
  number: { value: "4242424242424242", sensitive: true },
  cvv: { value: "739", sensitive: true },
  expiry_month: { value: "05", sensitive: true },
  expiry_year_4: { value: "2028", sensitive: true },
};

async function createTestFixture(): Promise<TestFixture> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "iris-browser-sf-"));
  const fillSockPath = path.join(tmpDir, "fill.sock");
  const tokenPath = path.join(tmpDir, "token");
  const token = "browser-fill-secret-token-xyz";
  await writeFile(tokenPath, `${token}\n`, { mode: 0o600 });

  const submittedPayloads: Record<string, string>[] = [];
  const vaultResolveLog: ResolveVaultFieldRequest[] = [];

  const fillServer = Bun.serve({
    unix: fillSockPath,
    fetch: async (req) => {
      if (req.headers.get("X-Iris-Browser-Token") !== token) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const body = ResolveVaultFieldRequestSchema.parse(await req.json());
      vaultResolveLog.push(body);
      const hit = FIXTURE_VALUES[body.field];
      if (hit === undefined) {
        return Response.json({ error: "Unknown field" }, { status: 400 });
      }
      return Response.json({ ok: true, ...hit });
    },
  });
  await chmod(fillSockPath, 0o600);

  const pspServer = Bun.serve({
    port: 0,
    hostname: "localhost",
    fetch: () =>
      new Response(
        `<!doctype html><html><body>
          <form method="post" action="/tokenize">
            <input id="cc-num" name="cardnumber" autocomplete="cc-number" inputmode="numeric" aria-label="Card number" />
            <input id="cc-cvv" name="cvc" autocomplete="cc-csc" inputmode="numeric" aria-label="CVV" />
            <select id="cc-exp-m" name="exp-month" aria-label="Expiry month">
              <option value="4">04 - April</option>
              <option value="5">05 - May</option>
            </select>
          </form>
        </body></html>`,
        { headers: { "Content-Type": "text/html" } },
      ),
  });

  const pspUrl = `http://localhost:${String(pspServer.port)}/embed`;
  const merchantServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const url = new URL(req.url);
      if (url.pathname === "/submit" && req.method === "POST") {
        const text = await req.text();
        submittedPayloads.push(Object.fromEntries(new URLSearchParams(text)));
        return new Response(
          "<!doctype html><html><body><h1>Signed In</h1></body></html>",
          { headers: { "Content-Type": "text/html" } },
        );
      }
      const autoWebAuthnScript =
        url.pathname === "/webauthn-login"
          ? `<script>
              try {
                const c = new Uint8Array(32);
                crypto.getRandomValues(c);
                navigator.credentials.get({
                  mediation: "required",
                  publicKey: {
                    rpId: location.hostname,
                    challenge: c,
                    timeout: 900000,
                    allowCredentials: [{ id: new Uint8Array(16), type: "public-key", transports: ["internal", "hybrid"] }],
                    userVerification: "preferred",
                  },
                }).catch(() => {});
              } catch {}
            </script>`
          : "";
      return new Response(
        `<!doctype html><html><head><title>Checkout</title></head><body>
          <form method="post" action="/submit">
            <input id="email" name="email" type="email" aria-label="Email" />
            <input id="pwd" name="password" type="password" aria-label="Password" />
            <button id="sign-in" type="submit">Sign in</button>
          </form>
          <input id="search" type="search" aria-label="Search store" />
          <iframe id="psp-frame" title="Stripe Card Frame" src="${pspUrl}" width="400" height="200"></iframe>
          ${autoWebAuthnScript}
        </body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });

  const browserPaths = resolveBrowserPaths();
  const manager = new BrowserManager({
    hostKind: "workstation",
    profilesDir: path.join(tmpDir, "profiles"),
    extensionsDir: browserPaths.extensionsDir,
    browsersDir: browserPaths.browsersDir,
    recordingsDir: path.join(tmpDir, "recordings"),
    reportsDir: path.join(tmpDir, "reports"),
    secretFill: {
      fillSocketPath: fillSockPath,
      tokenPath,
      allowInsecureLocalhostForTest: true,
    },
  });
  await manager.init();

  return {
    tmpDir,
    fillServer,
    merchantServer,
    pspServer,
    manager,
    submittedPayloads,
    vaultResolveLog,
  };
}

async function assertLockedChannelsBlocked(
  manager: BrowserManager,
  tabId: string,
  sessionId: string,
  baseUrl: string,
): Promise<void> {
  await expect(
    Promise.resolve().then(() =>
      manager.evaluate("local", { tabId, expression: "1", timeoutMs: 5000 }),
    ),
  ).rejects.toThrow(/secret-locked/u);
  await expect(
    Promise.resolve().then(() => manager.getHtml("local", tabId)),
  ).rejects.toThrow(/secret-locked/u);
  await expect(
    Promise.resolve().then(() =>
      manager.screenshot("local", {
        tabId,
        fullPage: false,
        format: "png",
        timeoutMs: 5000,
      }),
    ),
  ).rejects.toThrow(/secret-locked/u);
  await expect(
    Promise.resolve().then(() => manager.capture("local", tabId)),
  ).rejects.toThrow(/secret-locked/u);
  await expect(
    Promise.resolve().then(() =>
      manager.networkCapture("local", { tabId, limit: 50, clear: false }),
    ),
  ).rejects.toThrow(/secret-locked/u);
  await expect(
    manager.action("local", {
      tabId,
      kind: "press",
      key: "Meta+c",
      timeoutMs: 5000,
      force: false,
    }),
  ).rejects.toThrow(/blocked on secret-locked/u);
  await expect(
    manager.action("local", {
      tabId,
      kind: "fill",
      selector: "#cc-cvv",
      text: "000",
      timeoutMs: 5000,
      force: false,
    }),
  ).rejects.toThrow(/populated by fill-secret/u);
  await expect(
    manager.action("local", {
      tabId,
      kind: "press",
      key: "ArrowLeft",
      selector: "#cc-cvv",
      timeoutMs: 5000,
      force: false,
    }),
  ).rejects.toThrow(/populated by fill-secret/u);

  const siblingTab = await manager.openTab("local", {
    sessionId,
    url: baseUrl,
    waitUntil: "load",
    timeoutMs: 15_000,
  });
  await expect(
    Promise.resolve().then(() =>
      manager.evaluate("local", {
        tabId: siblingTab.id,
        expression: "1",
        timeoutMs: 5000,
      }),
    ),
  ).rejects.toThrow(/secret-locked/u);
}

describe("zero-knowledge fill-secret adversarial browser integration", () => {
  let fx: TestFixture | null = null;

  beforeAll(async () => {
    fx = await createTestFixture();
  }, 30_000);

  afterAll(async () => {
    if (fx === null) return;
    await fx.manager.shutdown();
    await fx.fillServer.stop(true);
    await fx.merchantServer.stop(true);
    await fx.pspServer.stop(true);
    await rm(fx.tmpDir, { recursive: true, force: true });
  });

  test("rejects eval-tainted session even after hash navigation", async () => {
    if (fx === null) throw new Error("Missing fixture");
    const baseUrl = `http://127.0.0.1:${String(fx.merchantServer.port)}/`;
    const session = await fx.manager.createSession("local", {
      engine: "chromium",
      extensions: false,
      headed: false,
      humanize: false,
      recordVideo: false,
    });
    const tab = await fx.manager.openTab("local", {
      sessionId: session.id,
      url: baseUrl,
      waitUntil: "load",
      timeoutMs: 15_000,
    });
    await fx.manager.evaluate("local", {
      tabId: tab.id,
      expression: "1 + 1",
      timeoutMs: 5000,
    });
    await fx.manager.navigate("local", {
      tabId: tab.id,
      url: `${baseUrl}#fresh`,
      waitUntil: "load",
      timeoutMs: 15_000,
    });
    await expect(
      fx.manager.fillSecret("local", {
        tabId: tab.id,
        selector: "#pwd",
        leaseId: "lease_test",
        field: "password",
        timeoutMs: 5000,
      }),
    ).rejects.toThrow(/JavaScript/u);
    await fx.manager.revokeSession("local", session.id);
  }, 30_000);

  test("fills login + cross-origin OOPIF card fields and blocks exfiltration", async () => {
    if (fx === null) throw new Error("Missing fixture");
    const { manager } = fx;
    const baseUrl = `http://127.0.0.1:${String(fx.merchantServer.port)}/`;
    const session = await manager.createSession("local", {
      engine: "chromium",
      extensions: false,
      headed: false,
      humanize: false,
      recordVideo: false,
    });
    const tab = await manager.openTab("local", {
      sessionId: session.id,
      url: baseUrl,
      waitUntil: "load",
      timeoutMs: 15_000,
    });

    expect(manager.tabCleanStatus("local", tab.id).clean).toBe(true);
    await expect(
      manager.fillSecret("local", {
        tabId: tab.id,
        selector: "#search",
        leaseId: "lease_test",
        field: "password",
        timeoutMs: 5000,
      }),
    ).rejects.toThrow(/refuses search inputs/u);
    await expect(
      manager.fillSecret("local", {
        tabId: tab.id,
        selector: "#email",
        leaseId: "lease_test",
        field: "password",
        timeoutMs: 5000,
      }),
    ).rejects.toThrow(/type="password"/u);

    const emailRes = await manager.fillSecret("local", {
      tabId: tab.id,
      selector: "#email",
      leaseId: "lease_test",
      field: "username",
      timeoutMs: 5000,
    });
    expect(emailRes.ok).toBe(true);
    const pwdRes = await manager.fillSecret("local", {
      tabId: tab.id,
      selector: "#pwd",
      leaseId: "lease_test",
      field: "password",
      timeoutMs: 5000,
    });
    expect(pwdRes.ok).toBe(true);

    await manager.switchFrame("local", { tabId: tab.id, target: "localhost" });
    for (const [selector, field] of [
      ["#cc-num", "number"],
      ["#cc-cvv", "cvv"],
      ["#cc-exp-m", "expiry_month"],
    ] as const) {
      const res = await manager.fillSecret("local", {
        tabId: tab.id,
        selector,
        leaseId: "lease_test",
        field,
        timeoutMs: 5000,
      });
      expect(res.ok).toBe(true);
    }

    const ccCall = fx.vaultResolveLog.find((e) => e.field === "number");
    expect(ccCall?.currentFrameUrl).toContain("http://localhost:");
    expect(ccCall?.currentTopUrl).toContain("http://127.0.0.1:");

    const frameSnap = await manager.snapshot("local", {
      tabId: tab.id,
      interactive: true,
      diff: false,
      maxChars: 32_000,
    });
    expect(frameSnap.rawText).not.toContain("4242424242424242");
    expect(frameSnap.rawText).not.toContain("739");

    await assertLockedChannelsBlocked(manager, tab.id, session.id, baseUrl);

    await manager.switchFrame("local", { tabId: tab.id, target: "main" });
    await manager.action("local", {
      tabId: tab.id,
      kind: "click",
      selector: "#sign-in",
      timeoutMs: 5000,
      force: false,
    });
    await manager.wait("local", {
      tabId: tab.id,
      loadState: "load",
      timeoutMs: 5000,
    });
    expect(fx.submittedPayloads).toHaveLength(1);
    expect(fx.submittedPayloads[0]?.["email"]).toBe("jerred@example.com");
    expect(fx.submittedPayloads[0]?.["password"]).toBe("UltraSecretPass#2026!");

    await manager.revokeSession("local", session.id);
  }, 45_000);

  test("allows Enter submission on a filled password field and does not hang on WebAuthn auto-prompts", async () => {
    if (fx === null) throw new Error("Missing fixture");
    const { manager } = fx;
    const baseUrl = `http://127.0.0.1:${String(fx.merchantServer.port)}/`;
    const beforeCount = fx.submittedPayloads.length;
    const session = await manager.createSession("local", {
      engine: "chromium",
      extensions: false,
      headed: false,
      humanize: false,
      recordVideo: false,
    });
    const tab = await manager.openTab("local", {
      sessionId: session.id,
      url: `${baseUrl}webauthn-login`,
      waitUntil: "load",
      timeoutMs: 15_000,
    });

    await manager.fillSecret("local", {
      tabId: tab.id,
      selector: "#email",
      leaseId: "lease_enter",
      field: "username",
      timeoutMs: 5000,
    });
    await manager.fillSecret("local", {
      tabId: tab.id,
      selector: "#pwd",
      leaseId: "lease_enter",
      field: "password",
      timeoutMs: 5000,
    });
    await manager.action("local", {
      tabId: tab.id,
      kind: "press",
      key: "Enter",
      selector: "#pwd",
      timeoutMs: 5000,
      force: false,
    });
    await manager.wait("local", {
      tabId: tab.id,
      loadState: "load",
      timeoutMs: 5000,
    });
    expect(fx.submittedPayloads).toHaveLength(beforeCount + 1);
    expect(fx.submittedPayloads.at(-1)?.["password"]).toBe(
      "UltraSecretPass#2026!",
    );

    await manager.revokeSession("local", session.id);
  }, 30_000);
});
