import { afterEach, describe, expect, it } from "vitest";
import { discordAuthenticationTransport } from "#lib/discord/auth-transport.ts";
import { discordPasswordToken } from "#lib/discord/auth.ts";

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
});

/** Run the real SDK login against a local server that answers like Discord. */
async function login(answer: () => Response): Promise<unknown> {
  const paths: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      paths.push(new URL(request.url).pathname);
      return answer();
    },
  });
  const transport = discordAuthenticationTransport(
    `http://127.0.0.1:${String(server.port)}/api`,
  );
  stop = () => {
    transport.close();
    void server.stop(true);
  };
  try {
    return await discordPasswordToken(
      "fixture@example.invalid",
      "fixture-password",
      transport.request,
    );
  } catch (error) {
    return error;
  } finally {
    expect(paths.filter((path) => path.endsWith("/auth/login"))).toHaveLength(
      1,
    );
  }
}

const formError = (code: string, message: string) => ({
  code: 50_035,
  message: "Invalid Form Body",
  errors: { login: { _errors: [{ code, message }] } },
});

describe("Discord login refused through the SDK", () => {
  it("returns the session when Discord accepts", async () => {
    expect(await login(() => Response.json({ token: "fixture-session" }))).toBe(
      "fixture-session",
    );
  });

  it.each([
    [
      400,
      {
        captcha_key: ["captcha-required"],
        captcha_sitekey: "private-sitekey",
        captcha_service: "hcaptcha",
      },
      "captcha",
    ],
    [
      400,
      formError("INVALID_LOGIN", "Login or password is invalid."),
      "bad-credentials",
    ],
    [
      400,
      formError(
        "ACCOUNT_LOGIN_VERIFICATION_EMAIL",
        "New login location detected, please check your e-mail.",
      ),
      "verification-required",
    ],
    [403, { code: 20_013, message: "private" }, "account-restricted"],
    [
      403,
      { user_id: "1", suspended_user_token: "private-token" },
      "account-restricted",
    ],
    [400, { code: 1, message: "private" }, "unknown"],
    [503, { message: "private" }, "network"],
  ])("names HTTP %s %j as %s", async (status, body, reason) => {
    const error = await login(() => Response.json(body, { status }));
    expect(error).toMatchObject({ reason });
    expect(String(error)).not.toMatch(/private|fixture/);
  });
});
