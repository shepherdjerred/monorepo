import { DiscordGuildIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import { afterEach, describe, expect, test } from "vitest";
import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  exploreAllowlist,
  exploreGuildCommandGuildIds,
  isExploreConfigured,
  isExploreGuildAllowed,
} from "#src/explore/access.ts";

const originalEnvironment = Bun.env["ENVIRONMENT"];

/**
 * Env is mutated directly with `resetConfigurationForTests` rather than
 * the former Bun module mock, which leaked across sibling test files.
 */
function withAllowlist(value: string | undefined): void {
  if (value === undefined) {
    delete Bun.env["EXPLORE_GUILD_ALLOWLIST"];
  } else {
    Bun.env["EXPLORE_GUILD_ALLOWLIST"] = value;
  }
  resetConfigurationForTests();
}

afterEach(() => {
  withAllowlist(undefined);
  if (originalEnvironment === undefined) {
    delete Bun.env["ENVIRONMENT"];
  } else {
    Bun.env["ENVIRONMENT"] = originalEnvironment;
  }
  resetConfigurationForTests();
});

describe("explore access", () => {
  test("an empty or whitespace allowlist also admits nobody", () => {
    Bun.env["ENVIRONMENT"] = "beta";
    withAllowlist("  , ,");
    expect(exploreAllowlist()).toEqual([]);
    expect(isExploreConfigured()).toBe(false);
  });

  test("entries are split and trimmed", () => {
    Bun.env["ENVIRONMENT"] = "beta";
    withAllowlist(
      " 111111111111111111 , 222222222222222222,333333333333333333 ",
    );
    expect(exploreAllowlist()).toEqual([
      "111111111111111111",
      "222222222222222222",
      "333333333333333333",
    ]);
    expect(isExploreConfigured()).toBe(true);
  });

  test("production is configured without an allowlist and uses global commands", () => {
    Bun.env["ENVIRONMENT"] = "prod";
    withAllowlist(undefined);

    expect(isExploreConfigured()).toBe(true);
    expect(
      isExploreGuildAllowed(DiscordGuildIdSchema.parse("999999999999999999")),
    ).toBe(true);
    expect(exploreGuildCommandGuildIds()).toEqual([]);
  });

  test("beta keeps Explore guild-scoped to the allowlist", () => {
    Bun.env["ENVIRONMENT"] = "beta";
    withAllowlist("111111111111111111,222222222222222222");

    expect(
      isExploreGuildAllowed(DiscordGuildIdSchema.parse("111111111111111111")),
    ).toBe(true);
    expect(
      isExploreGuildAllowed(DiscordGuildIdSchema.parse("999999999999999999")),
    ).toBe(false);
    expect(exploreGuildCommandGuildIds()).toEqual([
      "111111111111111111",
      "222222222222222222",
    ]);
  });
});
