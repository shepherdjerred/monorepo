import { afterEach, expect, test, vi } from "vitest";
import { visitAuditLogin } from "./auth.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function recordLogin(base: string, redirected = "about:blank") {
  const actions: string[] = [];
  const page = {
    goto(href: string) {
      actions.push(href);
      return Promise.resolve(null);
    },
    url: () => redirected,
  };
  const { app, local } = await visitAuditLogin(page, base, "/app/login");
  return { actions, local, origin: app.origin };
}

test.each(["localhost", "127.0.0.1"])(
  "a blank page on %s goes straight to seeded login without Discord",
  async (host) => {
    vi.stubEnv("SCOUT_DESIGN_AUDIT_DISCORD_ID", "000000000000000123");
    const origin = `http://${host}:5180`;
    expect(await recordLogin(origin)).toEqual({
      actions: [
        `${origin}/api/dev/login?discordId=000000000000000123&returnTo=%2Fapp%2Flogin`,
      ],
      local: true,
      origin,
    });
  },
);

test("beta resolves the app origin before handing off to Discord", async () => {
  const base = "https://localhost.example";
  const origin = "https://beta.example";
  expect(await recordLogin(base, `${origin}/app/login`)).toEqual({
    actions: [
      `${base}/app/login`,
      `${origin}/app/login?returnTo=%2Fapp%2Flogin`,
    ],
    origin,
    local: false,
  });
});
