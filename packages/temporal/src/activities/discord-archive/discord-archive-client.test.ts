import { afterEach, describe, expect, test, vi } from "vitest";
import { DiscordRestClient } from "#shared/discord-archive/discord-rest-client.ts";
import { glitterGuildProfile } from "#shared/discord-archive/guild-profiles.ts";
import {
  resetVerifiedProfilesForTest,
  verifyProfileApplication,
} from "./discord-archive-client.ts";
import { assertApplicationMatchesProfile } from "./discord-archive-discord.ts";

function permissiveClient(): DiscordRestClient {
  return new DiscordRestClient({
    token: "token",
    rateLimitCoordinator: {
      tryAcquire: async () => ({ acquired: true, retryAfterMs: 0 }),
      release: async () => true,
    },
    metrics: {
      recordRequest: () => {
        // Outcomes are not under test here.
      },
    },
    hooks: {
      cancellationSignal: new AbortController().signal,
      onProgress: () => {
        // Progress is not under test here.
      },
      wait: async () => {
        // Nothing in these tests waits.
      },
    },
  });
}

function stubApplication(applicationId: string) {
  let calls = 0;
  const implementation = Object.assign(
    async () => {
      calls += 1;
      return Response.json({ id: applicationId });
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(implementation);
  return { spy, calls: () => calls };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetVerifiedProfilesForTest();
});

describe("Discord archive application verification", () => {
  test("accepts a token whose application matches the profile", () => {
    const profile = glitterGuildProfile();
    expect(() =>
      assertApplicationMatchesProfile({
        profile,
        applicationId: profile.applicationId,
      }),
    ).not.toThrow();
  });

  test("fails loudly when the token belongs to another application", () => {
    const profile = glitterGuildProfile();
    expect(() =>
      assertApplicationMatchesProfile({
        profile,
        applicationId: "1",
      }),
    ).toThrow(/does not match guild profile glitter-boys/);
  });

  test("verifies once per process and then trusts the mounted credential", async () => {
    const profile = glitterGuildProfile();
    const stub = stubApplication(profile.applicationId);
    const client = permissiveClient();
    await verifyProfileApplication(client, profile);
    await verifyProfileApplication(client, profile);
    expect(stub.calls()).toBe(1);
  });

  test("a mismatch is not cached and keeps failing", async () => {
    const profile = glitterGuildProfile();
    const stub = stubApplication("1");
    const client = permissiveClient();
    await expect(verifyProfileApplication(client, profile)).rejects.toThrow(
      /does not match guild profile/,
    );
    await expect(verifyProfileApplication(client, profile)).rejects.toThrow(
      /does not match guild profile/,
    );
    expect(stub.calls()).toBe(2);
  });
});
