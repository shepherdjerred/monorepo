import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { Login } from "#src/routes/login.tsx";

function render(url: string): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <Login />
    </MemoryRouter>,
  );
}

describe("Login", () => {
  test("offers Discord and nothing else, returning where the reader was", () => {
    const html = render("/login?returnTo=%2Fapp%2Fplayers");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain(
      'href="/api/auth/discord/start?returnTo=%2Fapp%2Fplayers"',
    );
    expect(html).toContain("Sign in with Discord");
    expect(html).not.toContain("Riot");
  });

  test("names the tab apart from its slogan", () => {
    expect(render("/login")).toContain('data-page-title="Sign in"');
  });

  test("returns to the app home by default", () => {
    expect(render("/login")).toContain("returnTo=%2Fapp%2F");
  });

  test("says why a sign-in failed", () => {
    expect(render("/login")).not.toContain('role="alert"');
    expect(render("/login?error=access_denied")).toContain(
      "You denied Scout access.",
    );
  });
});
