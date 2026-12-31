import { afterAll, afterEach, describe, expect, test } from "vitest";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { DEV_PLACEHOLDER } from "@scout-for-lol/data/build-identity.ts";
import { ScoutUserIdSchema } from "@scout-for-lol/data";
import { resetConfigurationForTests } from "#src/configuration.ts";
import { ME } from "#src/configuration/flags.ts";
import { handleVersion, versionBody } from "#src/http/version.ts";
import { signSession } from "#src/trpc/jwt.ts";

const { prisma } = createTestDatabase("http-version");

afterAll(async () => {
  await prisma.$disconnect();
});

function setBuildEnv(values: {
  VERSION: string;
  GIT_SHA: string;
  CONTRACT_HASH: string;
}): void {
  Bun.env["VERSION"] = values.VERSION;
  Bun.env["GIT_SHA"] = values.GIT_SHA;
  Bun.env["CONTRACT_HASH"] = values.CONTRACT_HASH;
  // JWT_SIGNING_SECRET is owned by test-setup.ts for the whole suite (a valid
  // >= 32 char throwaway key). Do NOT set or delete it here: the owner-session
  // test only needs sign/verify to round-trip against the same configuration,
  // and deleting it in afterEach would wipe the secret for every sibling e2e
  // test file that runs afterward (rbac-http, ai/http-route), failing them.
  resetConfigurationForTests();
}

afterEach(() => {
  delete Bun.env["VERSION"];
  delete Bun.env["GIT_SHA"];
  delete Bun.env["CONTRACT_HASH"];
  resetConfigurationForTests();
});

describe("versionBody", () => {
  test("returns the baked build identity", () => {
    setBuildEnv({
      VERSION: "2.0.0-1234",
      GIT_SHA: "abcdef1234567890",
      CONTRACT_HASH: "cafebabe",
    });
    expect(versionBody()).toEqual({
      version: "2.0.0-1234",
      gitSha: "abcdef1234567890",
      contractHash: "cafebabe",
    });
  });

  test("lifts a raw bake number to 2.0.0-<build>", () => {
    setBuildEnv({
      VERSION: "14999",
      GIT_SHA: "abcdef1234567890",
      CONTRACT_HASH: "cafebabe",
    });
    expect(versionBody()).toEqual({
      version: "2.0.0-14999",
      gitSha: "abcdef1234567890",
      contractHash: "cafebabe",
    });
  });
});

describe("handleVersion", () => {
  test("serves JSON with no-store and the provided CORS headers, and neutralizes the contract hash for anonymous clients", async () => {
    setBuildEnv({
      VERSION: "2.0.0-1234",
      GIT_SHA: "abcdef1234567890",
      CONTRACT_HASH: "cafebabe",
    });
    const response = await handleVersion(
      new Request("https://scout-for-lol.com/api/version"),
      {
        "Access-Control-Allow-Origin": "https://scout-for-lol.com",
      },
      prisma,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://scout-for-lol.com",
    );
    // No session → non-owner → the real contract hash is withheld and the
    // client's no-mismatch sentinel is returned so no bundle shows the banner.
    expect(await response.json()).toEqual({
      version: "2.0.0-1234",
      gitSha: "abcdef1234567890",
      contractHash: DEV_PLACEHOLDER,
      canViewContractMismatch: false,
    });
  });

  test.each([
    ["by their Discord ID", () => Promise.resolve(ScoutUserIdSchema.parse(ME))],
    [
      "by another key linked to it",
      async () => {
        const user = await storeTestUser(prisma, ME);
        return user.id;
      },
    ],
  ])(
    "returns the real hash to an owner session keyed %s",
    async (_key, account) => {
      setBuildEnv({
        VERSION: "2.0.0-1234",
        GIT_SHA: "abcdef1234567890",
        CONTRACT_HASH: "cafebabe",
      });
      const { jwt } = await signSession({ userId: await account() });
      const response = await handleVersion(
        new Request("https://scout-for-lol.com/api/version", {
          headers: { Cookie: `scout_session=${jwt}` },
        }),
        {},
        prisma,
      );

      expect(await response.json()).toEqual({
        version: "2.0.0-1234",
        gitSha: "abcdef1234567890",
        contractHash: "cafebabe",
        canViewContractMismatch: true,
      });
    },
  );

  test("treats a malformed session cookie as unauthenticated and withholds the hash", async () => {
    setBuildEnv({
      VERSION: "2.0.0-1234",
      GIT_SHA: "abcdef1234567890",
      CONTRACT_HASH: "cafebabe",
    });
    const response = await handleVersion(
      new Request("https://scout-for-lol.com/api/version", {
        headers: { Cookie: "scout_session=%E0%A4%A" },
      }),
      {},
      prisma,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      contractHash: DEV_PLACEHOLDER,
      canViewContractMismatch: false,
    });
  });
});
