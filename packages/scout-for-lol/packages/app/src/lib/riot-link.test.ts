import { describe, expect, test } from "vitest";
import {
  linkCompletion,
  RIOT_LINK_MESSAGES,
  riotLinkMessage,
} from "#src/lib/riot-link.ts";

describe("finishing a Riot link", () => {
  test("says nothing went wrong only for a link", () => {
    expect(linkCompletion("linked")).toEqual({
      result: "linked",
      error: null,
    });
    for (const kind of ["account-conflict", "expired"] as const) {
      expect(linkCompletion(kind)).toEqual({
        result: kind,
        error: RIOT_LINK_MESSAGES[kind],
      });
    }
  });

  test("still fails out loud on a kind it has never heard of", () => {
    expect(linkCompletion("something-new")).toEqual({
      result: "failed",
      error: RIOT_LINK_MESSAGES.expired,
    });
  });

  test("shows no message for an address it doesn't know", () => {
    expect(riotLinkMessage("something-new")).toBeNull();
    expect(riotLinkMessage(null)).toBeNull();
  });
});
