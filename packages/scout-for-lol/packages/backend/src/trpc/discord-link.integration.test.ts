import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { z } from "zod";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";

const trpc = await createOfflineTrpcHarness("discord-link");
const { createContext, SESSION_COOKIE } = await import("#src/trpc/context.ts");
const { signSession } = await import("#src/trpc/jwt.ts");

const ANA = testAccountId("5201");
const ErrorSchema = z.object({
  error: z.object({
    data: z.object({ code: z.string(), discordLinkRequired: z.boolean() }),
  }),
});
const SessionSchema = z.object({
  result: z.object({
    data: z.object({
      user: z.object({ id: z.string(), discordId: z.string().nullable() }),
    }),
  }),
});

let cookie = "";

async function query(procedure: string): Promise<unknown> {
  const request = new Request(`http://localhost/trpc/${procedure}`, {
    headers: cookie === "" ? {} : { cookie },
  });
  const response = await fetchRequestHandler({
    endpoint: "/trpc",
    req: request,
    router: trpc.appRouter,
    createContext: () => createContext(request),
  });
  return await response.json();
}

async function signInAs(userId: Parameters<typeof signSession>[0]["userId"]) {
  const { jwt } = await signSession({ userId });
  cookie = `${SESSION_COOKIE}=${jwt}`;
}

beforeAll(() => {
  trpc.setMembership([]);
});

beforeEach(async () => {
  cookie = "";
  await trpc.prisma.user.deleteMany();
});

afterAll(async () => {
  await trpc.prisma.$disconnect();
});

describe("a signed-in account without Discord", () => {
  beforeEach(async () => {
    const id = testScoutUserId(ANA);
    await trpc.prisma.user.create({
      data: { id, discordUsername: "no-discord" },
    });
    await signInAs(id);
  });

  test("is signed in, with no Discord ID", async () => {
    const session = SessionSchema.parse(await query("auth.sessionState"));
    expect(session.result.data.user).toEqual({
      id: testScoutUserId(ANA),
      discordId: null,
    });
  });

  test("is told to link Discord where Discord is needed", async () => {
    const refusal = ErrorSchema.parse(await query("guild.listManageable"));
    expect(refusal.error.data).toEqual({
      code: "FORBIDDEN",
      discordLinkRequired: true,
    });
  });

  test.each([
    `competition.mine?input=${encodeURIComponent('{"state":"active"}')}`,
    "report.mine?input=%7B%7D",
  ])("has an empty list across servers: %s", async (path) => {
    expect(await query(path)).toMatchObject({
      result: { data: { items: [], total: 0, partial: false } },
    });
  });
});

test("being signed out is not a missing Discord link", async () => {
  const refusal = ErrorSchema.parse(await query("guild.listManageable"));
  expect(refusal.error.data).toEqual({
    code: "UNAUTHORIZED",
    discordLinkRequired: false,
  });
});

test("a session for a row the previous release inserted keeps its Discord ID", async () => {
  await trpc.prisma.$executeRaw`
    INSERT INTO "User" ("discordId", "discordUsername", "analyticsUserId", "updatedAt")
    VALUES (${ANA}, 'previous-release', ${crypto.randomUUID()}, NOW())`;
  const user = await trpc.prisma.user.findFirstOrThrow();
  expect(await trpc.prisma.discordIdentity.count()).toBe(0);
  await signInAs(user.id);

  const session = SessionSchema.parse(await query("auth.sessionState"));
  expect(session.result.data.user).toEqual({ id: ANA, discordId: ANA });
});
