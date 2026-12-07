import { expect, test } from "vitest";
import { requireCliValue, unresolvedSecrets } from "#scripts/migration-core.ts";

test("reports missing and unresolved 1Password values", () => {
  expect(
    unresolvedSecrets({
      DISCORD_TOKEN: "op://vault/token",
      DISCORD_CLIENT_SECRET: "secret",
      JWT_SIGNING_SECRET: "secret",
    }),
  ).toEqual(["DISCORD_TOKEN", "RIOT_API_KEY"]);
});

test("requires a value after a CLI flag", () => {
  expect(requireCliValue(["--web-port", "4321"], 0, "--web-port")).toBe("4321");
  expect(() => requireCliValue(["--web-port"], 0, "--web-port")).toThrow(
    "--web-port requires a value",
  );
});
