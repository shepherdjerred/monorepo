import { describe, expect, it } from "vitest";
import { PromotionLoginsSchema } from "./logins.ts";
import { promotionSecretTokens } from "./redaction.ts";
import {
  PromotionSignInError,
  promotionDiscordFailure,
  promotionDiscordStart,
} from "./discord-session.ts";

const login = {
  username: "outreach@example.invalid",
  password: "fixture-password",
};

describe("outreach Discord session", () => {
  it("never sends the password once a session is enrolled", () => {
    const start = promotionDiscordStart({ ...login, session: "fixture-token" });
    expect(start).toEqual({
      mode: "--user-only",
      env: { DISCORD_USER_TOKEN: "fixture-token" },
    });
  });

  it("uses the password only without a session", () => {
    expect(promotionDiscordStart(login)).toEqual({
      mode: "--password-login",
      env: {
        DISCORD_USER_EMAIL: "outreach@example.invalid",
        DISCORD_USER_PASSWORD: "fixture-password",
      },
    });
  });

  it("redacts an enrolled session", () => {
    const logins = PromotionLoginsSchema.parse({
      discord: { ...login, session: "fixture-token" },
    });
    expect(promotionSecretTokens(logins, {})).toContain("fixture-token");
  });

  it("asks for a sign-in only when a person can clear the failure", () => {
    const expired = promotionDiscordFailure(
      "Discord login failed [session-expired]: private detail",
    );
    expect(expired).toBeInstanceOf(PromotionSignInError);
    expect(expired.message).toContain("Jerred: sign in");
    for (const stderr of [
      "Discord login failed [network]: private detail",
      "Discord login failed [invented]: private detail",
      "private detail",
    ]) {
      const error = promotionDiscordFailure(stderr);
      expect(error).not.toBeInstanceOf(PromotionSignInError);
      expect(error.message).not.toContain("private detail");
    }
  });
});
