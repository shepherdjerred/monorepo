import type { Page } from "@playwright/test";
import { afterEach, expect, test, vi } from "vitest";
import { visitAuditLogin } from "./auth.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

function loginPage(redirected = "about:blank", status = 200) {
  const goto = vi.fn<Page["goto"]>();
  const body = vi.fn().mockResolvedValue(Buffer.from("<html></html>"));
  vi.mocked(goto, { partial: true }).mockResolvedValue({
    ok: () => status === 200,
    status: () => status,
    body,
  });
  return { goto, url: () => redirected, body };
}

test.each(["localhost", "127.0.0.1"])(
  "a blank page on %s goes straight to seeded login without Discord",
  async (host) => {
    vi.stubEnv("SCOUT_DESIGN_AUDIT_DISCORD_ID", "000000000000000123");
    const origin = `http://${host}:5180`;
    const page = loginPage();
    const { app, local } = await visitAuditLogin(page, origin, "/app/login");
    expect(page.goto.mock.calls).toEqual([
      [
        `${origin}/api/dev/login?discordId=000000000000000123&returnTo=%2Fapp%2Flogin`,
        { waitUntil: "commit" },
      ],
    ]);
    expect(page.body).toHaveBeenCalledOnce();
    expect(local).toBe(true);
    expect(app.origin).toBe(origin);
  },
);

test("a failed or interrupted landing fails login", async () => {
  const login = (page: ReturnType<typeof loginPage>) =>
    visitAuditLogin(page, "http://localhost:5180", "/app/login");
  await expect(login(loginPage("about:blank", 502))).rejects.toThrow("502");
  const missing = loginPage();
  missing.goto.mockResolvedValueOnce(null);
  await expect(login(missing)).rejects.toThrow("no response");
  const page = loginPage();
  page.body.mockRejectedValue(new Error("interrupted"));
  await expect(login(page)).rejects.toThrow("interrupted");
});

test("a real local destination still waits for its DOM", async () => {
  const page = loginPage();
  await visitAuditLogin(page, "http://localhost:5180", "/app/");
  expect(page.goto).toHaveBeenCalledWith(expect.any(String), {
    waitUntil: "domcontentloaded",
  });
});

test("beta resolves the app origin before handing off to Discord", async () => {
  const base = "https://localhost.example";
  const origin = "https://beta.example";
  const page = loginPage(`${origin}/app/login`);
  const { app, local } = await visitAuditLogin(page, base, "/app/login");
  const dom = { waitUntil: "domcontentloaded" };
  expect(page.goto.mock.calls).toEqual([
    [`${base}/app/login`, dom],
    [`${origin}/app/login?returnTo=%2Fapp%2Flogin`, dom],
  ]);
  expect(app.origin).toBe(origin);
  expect(local).toBe(false);
});
