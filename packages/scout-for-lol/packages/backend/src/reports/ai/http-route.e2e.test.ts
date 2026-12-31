/**
 * Authorization for the AI report-editor stream endpoint
 * (`POST /api/reports/query-agent/stream`). It must gate on `reports:create`
 * (the report-draft capability) and `reports:read` (the agent can preview
 * report-lake rows) via the shared RBAC resolver, NOT `assertGuildAdmin` —
 * otherwise a delegated Manager the UI told could use the editor always gets
 * 403.
 *
 * This suite disables `ai_reports_enabled` via flag override so a caller that
 * PASSES authorization deterministically falls through to the "not enabled" 403
 * (no LLM call). That makes the auth decision observable by the error message:
 * a denied caller is rejected with the missing permission, an authorized one
 * with the feature-disabled message.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { z } from "zod";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  permissionKey,
} from "@scout-for-lol/data";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import {
  createOfflineTrpcHarness,
  seedOfflineUser,
  seedServerPermissions,
} from "#src/testing/test-trpc-caller.ts";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import configuration, {
  resetConfigurationForTests,
} from "#src/configuration.ts";

const trpc = await createOfflineTrpcHarness("report-ai-http-e2e");
const { handleReportAiRoute } = await import("#src/reports/ai/http-route.ts");
const { signSession } = await import("#src/trpc/jwt.ts");

const guildId = DiscordGuildIdSchema.parse("100000000000009301");
const member = DiscordAccountIdSchema.parse("900000000000009301");
const cors: Record<string, string> = {};
let cookie = "";
const originalEnvironment = Bun.env["ENVIRONMENT"];

const ErrBody = z.object({ error: z.string() });

async function post(): Promise<Response | null> {
  const url = new URL("http://localhost/api/reports/query-agent/stream");
  return handleReportAiRoute(
    new Request(url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-csrf-token": "csrf",
        ...(configuration.webAppOrigin === undefined
          ? {}
          : { origin: configuration.webAppOrigin }),
        cookie,
      },
      body: JSON.stringify({ guildId, instructions: "make a win-rate report" }),
    }),
    url,
    cors,
  );
}

async function seedGrants(...keys: string[]): Promise<void> {
  await seedServerPermissions(trpc.prisma, guildId, member, keys);
}

beforeAll(async () => {
  await seedOfflineUser(trpc.prisma, member, "ai-e2e");
  const { jwt } = await signSession({ userId: testScoutUserId(member) });
  cookie = `scout_session=${jwt}; scout_csrf=csrf`;
});

afterAll(async () => {
  await trpc.prisma.$disconnect();
});

beforeEach(() => {
  resetFlagOverrides("ai_reports_enabled");
  addFlagOverride("ai_reports_enabled", false, {});
});

afterEach(() => {
  resetFlagOverrides("ai_reports_enabled");
  if (originalEnvironment === undefined) {
    delete Bun.env["ENVIRONMENT"];
  } else {
    Bun.env["ENVIRONMENT"] = originalEnvironment;
  }
  resetConfigurationForTests();
});

describe("report AI stream endpoint authorization", () => {
  test("when disabled by flag, generates nothing in production even for an authorized caller", async () => {
    // The route is governed by `ai_reports_enabled` rather than the
    // hard-disable policy. When the flag is switched off in production, an
    // authorized caller lands on the disabled 403 rather than a generation.
    Bun.env["ENVIRONMENT"] = "prod";
    resetConfigurationForTests();
    trpc.setMembership([{ guildId, asAdmin: false }]);
    await seedGrants(
      permissionKey({ resource: "reports", action: "create" }),
      permissionKey({ resource: "reports", action: "read" }),
    );

    const res = await post();
    expect(res?.status).toBe(403);
    const body = ErrBody.parse(await res?.json());
    expect(body.error).not.toContain("reports:create");
    expect(body.error).not.toContain("reports:read");
    expect(body.error.toLowerCase()).toContain("not enabled");
  });

  test("member without reports:create is denied on the missing permission", async () => {
    trpc.setMembership([{ guildId, asAdmin: false }]);
    await seedGrants();
    const res = await post();
    expect(res?.status).toBe(403);
    const body = ErrBody.parse(await res?.json());
    expect(body.error).toContain("reports:create");
  });

  test("reports:read alone is insufficient", async () => {
    trpc.setMembership([{ guildId, asAdmin: false }]);
    await seedGrants(permissionKey({ resource: "reports", action: "read" }));
    const res = await post();
    expect(res?.status).toBe(403);
    const body = ErrBody.parse(await res?.json());
    expect(body.error).toContain("reports:create");
  });

  test("reports:create is enough, since every member already reads reports", async () => {
    trpc.setMembership([{ guildId, asAdmin: false }]);
    await seedGrants(permissionKey({ resource: "reports", action: "create" }));
    const res = await post();
    // Player carries reports:read, so the create grant alone passes
    // authorization and reaches the disabled-feature 403.
    const body = ErrBody.parse(await res?.json());
    expect(body.error).not.toContain("reports:create");
    expect(body.error).not.toContain("reports:read");
  });

  test("member with reports:create and reports:read passes authorization", async () => {
    trpc.setMembership([{ guildId, asAdmin: false }]);
    await seedGrants(
      permissionKey({ resource: "reports", action: "create" }),
      permissionKey({ resource: "reports", action: "read" }),
    );
    const res = await post();
    // ai_reports_enabled defaults false, so passing auth yields the disabled
    // 403 — crucially not either permission error.
    const body = ErrBody.parse(await res?.json());
    expect(body.error).not.toContain("reports:create");
    expect(body.error).not.toContain("reports:read");
    expect(body.error.toLowerCase()).toContain("not enabled");
  });

  test("Discord admin (root) passes authorization without a grant", async () => {
    trpc.setMembership("root");
    await seedGrants();
    const res = await post();
    const body = ErrBody.parse(await res?.json());
    expect(body.error).not.toContain("reports:create");
    expect(body.error).not.toContain("reports:read");
  });
});
