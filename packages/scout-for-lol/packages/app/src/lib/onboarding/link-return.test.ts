import { describe, expect, test } from "vitest";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import {
  forgetSetupReturn,
  isLinkStepSkipped,
  LINK_RETURN_TTL_MS,
  rememberSetupReturn,
  setupReturnPath,
  skipLinkStep,
  peekSetupReturn,
} from "#src/lib/onboarding/link-return.ts";

const GUILD = DiscordGuildIdSchema.parse("377554990325301252");

/** `sessionStorage` for one tab. */
class TabStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe("returning to setup after linking", () => {
  test("keeps the server being set up until it is forgotten", () => {
    const storage = new TabStorage();
    rememberSetupReturn(storage, GUILD, 1000);
    expect(peekSetupReturn(storage, 2000)).toEqual({ guild: GUILD });
    expect(peekSetupReturn(storage, 2000)).toEqual({ guild: GUILD });
    forgetSetupReturn(storage);
    expect(peekSetupReturn(storage, 2000)).toBeNull();
  });

  test("expires after 15 minutes", () => {
    const storage = new TabStorage();
    rememberSetupReturn(storage, null, 0);
    expect(peekSetupReturn(storage, LINK_RETURN_TTL_MS + 1)).toBeNull();
  });

  test("never follows a stored address", () => {
    const storage = new TabStorage();
    for (const stored of [
      "https://evil.example.com",
      JSON.stringify({ to: "https://evil.example.com", guild: null, at: 0 }),
      JSON.stringify({ to: "setup", guild: "//evil.example.com", at: 0 }),
    ]) {
      storage.setItem("scout_riot_link_return", stored);
      expect(peekSetupReturn(storage, 1)).toBeNull();
    }
  });

  test("is forgotten when linking starts somewhere else", () => {
    const storage = new TabStorage();
    rememberSetupReturn(storage, GUILD, 0);
    forgetSetupReturn(storage);
    expect(peekSetupReturn(storage, 1)).toBeNull();
  });

  test("builds only setup paths", () => {
    expect(setupReturnPath(GUILD, "linked")).toBe(
      `/welcome?guild=${GUILD}&riot=linked`,
    );
    expect(setupReturnPath(null, "cancelled")).toBe("/welcome?riot=cancelled");
  });

  test("remembers that the link step was skipped", () => {
    const storage = new TabStorage();
    expect(isLinkStepSkipped(storage)).toBe(false);
    skipLinkStep(storage);
    expect(isLinkStepSkipped(storage)).toBe(true);
  });
});
