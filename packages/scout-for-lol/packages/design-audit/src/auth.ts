import { expect, type Page } from "@playwright/test";

function isLoopback(url: URL): boolean {
  return url.hostname === "127.0.0.1" || url.hostname === "localhost";
}

function requiredSecret(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required for beta Scout design checks`);
  }
  return value;
}

export async function visitAuditLogin(
  page: Pick<Page, "goto" | "url">,
  baseUrl: string,
  returnTo: string,
): Promise<{ app: URL; local: boolean }> {
  // Beta may redirect to a different app origin. The seeded local server
  // needs no discovery visit before the browser follows the login redirect.
  let app = new URL(baseUrl);
  const seeded = isLoopback(app);
  if (!seeded) {
    await page.goto(new URL("/app/login", app).toString(), {
      waitUntil: "domcontentloaded",
    });
    app = new URL(page.url());
  }

  const local = isLoopback(app);
  const login = new URL(local ? "/api/dev/login" : "/app/login", app.origin);
  if (local) {
    const discordId =
      process.env["SCOUT_DESIGN_AUDIT_DISCORD_ID"] ?? "000000000000000001";
    login.searchParams.set("discordId", discordId);
  }
  login.searchParams.set("returnTo", returnTo);
  // The seeded 302 sets the session cookie. Finish the redirected HTML
  // response, but don't wait for the neutral SPA's module graph just to
  // discard it at about:blank. OAuth and real targets still need the DOM.
  if (seeded && returnTo === "/app/login") {
    const response = await page.goto(login.toString(), { waitUntil: "commit" });
    if (response === null || !response.ok()) {
      throw new Error(
        `Dev login landing failed: ${response?.status().toString() ?? "no response"}`,
      );
    }
    await response.body();
  } else {
    await page.goto(login.toString(), { waitUntil: "domcontentloaded" });
  }
  return { app, local };
}

export async function signInForAudit(
  page: Page,
  baseUrl: string,
  returnTo = "/app/",
): Promise<void> {
  const { app: url, local } = await visitAuditLogin(page, baseUrl, returnTo);
  if (!local) {
    const loginLink = page.getByRole("link", { name: /discord/i });
    await expect(
      loginLink,
      "beta login must expose Discord OAuth",
    ).toBeVisible();
    await loginLink.click();
    await expect(page).toHaveURL(/discord\.com/);
    await page
      .getByLabel(/email/i)
      .fill(requiredSecret("SCOUT_DESIGN_AUDIT_DISCORD_EMAIL"));
    await page
      .getByLabel(/password/i)
      .fill(requiredSecret("SCOUT_DESIGN_AUDIT_DISCORD_PASSWORD"));
    await page.getByRole("button", { name: /log in|login/i }).click();
    const oneTimeCode = process.env["SCOUT_DESIGN_AUDIT_DISCORD_TOTP"];
    if (oneTimeCode !== undefined && oneTimeCode.length > 0) {
      const code = page.getByLabel(/authenticator|verification|code/i);
      if (await code.isVisible()) {
        await code.fill(oneTimeCode);
        await page
          .getByRole("button", { name: /submit|verify|continue/i })
          .click();
      }
    }
    const authorize = page.getByRole("button", { name: /authorize|allow/i });
    if (
      (await authorize.count()) > 0 &&
      (await authorize.first().isVisible())
    ) {
      await authorize.first().click();
    }
    await page.waitForURL(
      (candidate) =>
        candidate.origin === url.origin &&
        candidate.pathname.startsWith("/app"),
    );
  }

  // Assert where we landed, not merely where we did not. `not.toHaveURL(/login/)`
  // also passes while sitting on `/api/dev/login` itself, which is exactly what
  // happened when the backend was unreachable: the proxy returned 502, the
  // browser never followed a redirect, and this guard waved it through.
  await expect(page, "dev login must land on the app").toHaveURL(/\/app(\/|$)/);

  // Assert the login response established the browser session without issuing
  // a second request on Playwright's separate API connection. The protected
  // target route then independently proves the backend accepts this cookie;
  // duplicating its session query introduced an ECONNRESET race under the
  // three-worker audit load.
  const cookies = await page.context().cookies(url.origin);
  expect(
    cookies.some(
      (cookie) => cookie.name === "scout_session" && cookie.value.length > 0,
    ),
    "design audit login must establish a session cookie",
  ).toBe(true);
}
