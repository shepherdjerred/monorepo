import { Readable } from "node:stream";
import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  type GetObjectCommand,
} from "@aws-sdk/client-s3";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod/v4";
import {
  DiscordRestClient,
  type DiscordRestResponse,
} from "#shared/discord-archive/discord-rest-client.ts";
import { sha256 } from "#shared/discord-archive/discord-archive-projection.ts";
import {
  guildStructureManifestKey,
  GuildStructureManifestSchema,
} from "#shared/discord-archive/discord-archive-structure.ts";
import {
  glitterGuildProfile,
  resolveGuildProfile,
} from "#shared/discord-archive/guild-profiles.ts";
import type { CorpusStore } from "./discord-archive-store.ts";
import { verifyBotApplication } from "./discord-archive-discord.ts";
import { putImmutableObject } from "./discord-archive-storage.ts";
import {
  captureGuildStructure,
  verifyGuildStructureObjects,
} from "./discord-archive-structure.ts";

const SNAPSHOT_ID = "00000000-0000-4000-8000-000000000042";
const CAPTURED_AT = "2026-12-16T13:15:00.000Z";
const TSMC = resolveGuildProfile("tsmc");
const PREFIX = `guilds/${TSMC.guildId}/structure/${SNAPSHOT_ID}`;

function notFound(key: string): S3ServiceException {
  return new S3ServiceException({
    name: "NotFound",
    $fault: "client",
    $metadata: { httpStatusCode: 404 },
    message: key,
  });
}

/** An in-memory S3 that enforces nothing itself, so the helpers' own checks are under test. */
function memoryStore() {
  const objects = new Map<string, Uint8Array>();
  const puts: string[] = [];
  const client = new S3Client({ region: "us-east-1" });
  Object.defineProperty(client, "send", {
    value: vi.fn(
      async (
        command: GetObjectCommand | HeadObjectCommand | PutObjectCommand,
      ) => {
        const key = command.input.Key;
        if (key === undefined) throw new Error("missing key");
        if (command instanceof PutObjectCommand) {
          if (!(command.input.Body instanceof Uint8Array)) {
            throw new TypeError("expected a byte body");
          }
          puts.push(key);
          objects.set(key, command.input.Body);
          return { $metadata: {}, ETag: `"${sha256(command.input.Body)}"` };
        }
        const stored = objects.get(key);
        if (stored === undefined) throw notFound(key);
        if (command instanceof HeadObjectCommand) {
          return { $metadata: {}, ETag: `"${sha256(stored)}"` };
        }
        return {
          $metadata: {},
          Body: Object.assign(Readable.from([stored]), {
            transformToByteArray: async () => stored,
          }),
        };
      },
    ),
  });
  const store: CorpusStore = {
    name: "seaweedfs",
    guild: "tsmc",
    bucket: "test",
    client,
  };
  return { store, objects, puts };
}

function member(id: number) {
  return {
    user: { id: String(id), username: `user-${String(id)}`, avatar: null },
    roles: ["200"],
    joined_at: "2024-05-01T12:00:00.123000+00:00",
    flags: 0,
  };
}

function members(first: number, count: number) {
  return Array.from({ length: count }, (_, index) => member(first + index));
}

/** A canned response that fails the request instead of returning data. */
class Failure {
  public constructor(public readonly message: string) {}
}

type Responses = Record<string, unknown>;

function guildResponses(overrides: Responses = {}): Responses {
  const guildId = TSMC.guildId;
  return {
    [`/guilds/${guildId}?with_counts=true`]: {
      id: guildId,
      name: "The Storm",
      approximate_member_count: 2001,
      approximate_presence_count: 40,
      roles: [],
    },
    [`/guilds/${guildId}/roles`]: [
      { id: "200", name: "member", permissions: "1024", position: 1 },
      { id: guildId, name: "@everyone", permissions: "1024", position: 0 },
    ],
    [`/guilds/${guildId}/channels`]: [
      { id: "300", guild_id: guildId, name: "general", type: 0 },
      { id: "301", guild_id: guildId, name: "voice", type: 2 },
      { id: "302", guild_id: guildId, name: "Info", type: 4 },
    ],
    [`/guilds/${guildId}/emojis`]: [{ id: "400", name: "storm" }],
    [`/guilds/${guildId}/stickers`]: [],
    ...overrides,
  };
}

function memberPath(after: string): string {
  return `/guilds/${TSMC.guildId}/members?limit=1000&after=${after}`;
}

function fakeClient(responses: Responses) {
  const requests: string[] = [];
  return {
    requests,
    client: {
      get: async <T>(
        path: string,
        schema: z.ZodType<T>,
      ): Promise<DiscordRestResponse<T>> => {
        requests.push(path);
        if (!(path in responses)) throw new Error(`unexpected request ${path}`);
        const value = responses[path];
        if (value instanceof Failure) throw new TypeError(value.message);
        const rawBody = JSON.stringify(value);
        return {
          data: schema.parse(JSON.parse(rawBody)),
          rawBody,
          requestedAt: CAPTURED_AT,
          completedAt: CAPTURED_AT,
          retryCount: 0,
          rateLimit: {
            limit: null,
            remaining: null,
            resetAfterSeconds: null,
            bucket: null,
          },
        };
      },
    },
  };
}

function capture(input: {
  client: ReturnType<typeof fakeClient>["client"];
  store: CorpusStore;
}) {
  return captureGuildStructure({
    client: input.client,
    store: input.store,
    profile: TSMC,
    snapshotId: SNAPSHOT_ID,
    capturedAt: CAPTURED_AT,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Discord archive structure capture", () => {
  test("pages members until a short page and writes immutable verbatim objects", async () => {
    const { store, objects, puts } = memoryStore();
    const fake = fakeClient(
      guildResponses({
        [memberPath("0")]: members(1000, 1000),
        [memberPath("1999")]: members(2000, 1000),
        [memberPath("2999")]: members(3000, 1),
      }),
    );

    const result = await capture({ client: fake.client, store });

    expect(fake.requests).toEqual([
      `/guilds/${TSMC.guildId}?with_counts=true`,
      `/guilds/${TSMC.guildId}/roles`,
      `/guilds/${TSMC.guildId}/channels`,
      `/guilds/${TSMC.guildId}/emojis`,
      `/guilds/${TSMC.guildId}/stickers`,
      memberPath("0"),
      memberPath("1999"),
      memberPath("2999"),
    ]);
    expect(result.counts).toEqual({
      members: 2001,
      roles: 2,
      channels: 3,
      emojis: 1,
      stickers: 0,
    });

    // Every object lives under the snapshot prefix; the manifest is written last.
    expect(puts).toEqual([
      `${PREFIX}/guild.json`,
      `${PREFIX}/roles.json`,
      `${PREFIX}/channels.json`,
      `${PREFIX}/emojis.json`,
      `${PREFIX}/stickers.json`,
      `${PREFIX}/members.ndjson`,
      `${PREFIX}/manifest.json`,
    ]);
    expect(result.structureObject.key).toBe(`${PREFIX}/manifest.json`);
    const manifestBytes = objects.get(`${PREFIX}/manifest.json`);
    if (manifestBytes === undefined) throw new Error("manifest was not stored");
    expect(result.structureObject.sha256).toBe(sha256(manifestBytes));
    const manifest = GuildStructureManifestSchema.parse(
      JSON.parse(new TextDecoder().decode(manifestBytes)),
    );
    expect(manifest).toMatchObject({
      snapshotId: SNAPSHOT_ID,
      guildId: TSMC.guildId,
      capturedAt: CAPTURED_AT,
      approximateMemberCount: 2001,
    });
    for (const object of Object.values(manifest.objects)) {
      const bytes = objects.get(object.key);
      if (bytes === undefined) throw new Error(`missing ${object.key}`);
      expect(object.sha256).toBe(sha256(bytes));
    }

    // Verbatim: fields the pipeline does not validate survive in the objects.
    const rolesBytes = objects.get(`${PREFIX}/roles.json`);
    expect(new TextDecoder().decode(rolesBytes)).toBe(
      JSON.stringify(guildResponses()[`/guilds/${TSMC.guildId}/roles`]),
    );
    const lines = new TextDecoder()
      .decode(objects.get(`${PREFIX}/members.ndjson`))
      .trimEnd()
      .split("\n");
    expect(lines).toHaveLength(2001);
    expect(JSON.parse(lines[0] ?? "")).toEqual(member(1000));
    expect(JSON.parse(lines.at(-1) ?? "")).toEqual(member(3000));

    await expect(
      verifyGuildStructureObjects({
        store,
        guildId: TSMC.guildId,
        snapshotId: SNAPSHOT_ID,
        structureObject: result.structureObject,
      }),
    ).resolves.toMatchObject({ counts: result.counts });
  });

  test("asks for one more page when a page is exactly full", async () => {
    const { store } = memoryStore();
    const fake = fakeClient(
      guildResponses({
        [memberPath("0")]: members(1000, 1000),
        [memberPath("1999")]: [],
      }),
    );
    const result = await capture({ client: fake.client, store });
    expect(result.counts.members).toBe(1000);
    expect(fake.requests.filter((path) => path.includes("/members"))).toEqual([
      memberPath("0"),
      memberPath("1999"),
    ]);
  });

  test("rejects a member page that is not strictly ascending", async () => {
    const { store, puts } = memoryStore();
    const fake = fakeClient(
      guildResponses({ [memberPath("0")]: [member(5), member(4)] }),
    );
    await expect(capture({ client: fake.client, store })).rejects.toThrow(
      "not strictly ascending",
    );
    expect(puts).not.toContain(`${PREFIX}/manifest.json`);
  });

  test("rejects a response for a different guild", async () => {
    const { store } = memoryStore();
    const fake = fakeClient(
      guildResponses({
        [`/guilds/${TSMC.guildId}?with_counts=true`]: {
          id: "999",
          name: "Other",
          approximate_member_count: 1,
        },
      }),
    );
    await expect(capture({ client: fake.client, store })).rejects.toThrow(
      "Discord returned guild 999",
    );
  });

  test("a rerun reuses stored objects instead of colliding or refetching", async () => {
    const { store, puts, objects } = memoryStore();
    const first = fakeClient(
      guildResponses({
        [memberPath("0")]: new Failure("connection reset"),
      }),
    );
    await expect(capture({ client: first.client, store })).rejects.toThrow(
      "connection reset",
    );
    // The earlier attempt stored everything it read, but no manifest.
    expect(puts).toHaveLength(5);
    expect(objects.has(`${PREFIX}/manifest.json`)).toBe(false);

    // Live data moved between attempts: a changed guild payload must not collide.
    const second = fakeClient(
      guildResponses({
        [`/guilds/${TSMC.guildId}?with_counts=true`]: new Failure(
          "guild.json must be reused, not refetched",
        ),
        [memberPath("0")]: members(1000, 3),
      }),
    );
    const result = await capture({ client: second.client, store });
    expect(second.requests).toEqual([memberPath("0")]);
    expect(result.counts.members).toBe(3);

    // A complete rerun neither calls Discord nor writes anything.
    const putsBefore = puts.length;
    const third = fakeClient({});
    const again = await capture({ client: third.client, store });
    expect(third.requests).toEqual([]);
    expect(puts).toHaveLength(putsBefore);
    expect(again.structureObject).toEqual(result.structureObject);
  });

  test("never overwrites an immutable object with different bytes", async () => {
    const { store } = memoryStore();
    const key = `${PREFIX}/members.ndjson`;
    const write = (text: string) =>
      putImmutableObject({
        store,
        key,
        body: new TextEncoder().encode(text),
        contentType: "application/x-ndjson",
        writtenAt: CAPTURED_AT,
      });
    await write("a\n");
    await expect(write("a\n")).resolves.toMatchObject({ key });
    await expect(write("b\n")).rejects.toThrow("immutable object collision");
  });

  test("a 403 from the member list fails loudly without writing a manifest", async () => {
    const { store, puts } = memoryStore();
    const responses = guildResponses();
    const fetchStub = vi.spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request) => {
          const path = new URL(
            input instanceof Request ? input.url : String(input),
          );
          const key = `${path.pathname.replace("/api/v10", "")}${path.search}`;
          if (key.includes("/members?")) {
            return Response.json(
              { message: "Missing Access" },
              { status: 403 },
            );
          }
          return Response.json(responses[key]);
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    const client = new DiscordRestClient({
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
    });

    await expect(capture({ client, store })).rejects.toThrow(
      `Discord authorization failed with 403 for /guilds/${TSMC.guildId}/members`,
    );
    expect(fetchStub).toHaveBeenCalledTimes(6);
    expect(puts).not.toContain(`${PREFIX}/manifest.json`);
    expect(puts).not.toContain(`${PREFIX}/members.ndjson`);
  });
});

async function captured() {
  const { store, objects } = memoryStore();
  const fake = fakeClient(
    guildResponses({ [memberPath("0")]: members(1000, 3) }),
  );
  const result = await capture({ client: fake.client, store });
  return { store, objects, result };
}

describe("Discord archive structure verification", () => {
  test("detects a corrupted stored object", async () => {
    const { store, objects, result } = await captured();
    objects.set(`${PREFIX}/members.ndjson`, new TextEncoder().encode("{}\n"));
    await expect(
      verifyGuildStructureObjects({
        store,
        guildId: TSMC.guildId,
        snapshotId: SNAPSHOT_ID,
        structureObject: result.structureObject,
      }),
    ).rejects.toThrow("stored object checksum mismatch");
  });

  test("rejects a manifest belonging to another snapshot", async () => {
    const { store, result } = await captured();
    const otherSnapshot = "00000000-0000-4000-8000-000000000099";
    await expect(
      verifyGuildStructureObjects({
        store,
        guildId: TSMC.guildId,
        snapshotId: otherSnapshot,
        structureObject: result.structureObject,
      }),
    ).rejects.toThrow(
      guildStructureManifestKey({
        guildId: TSMC.guildId,
        snapshotId: otherSnapshot,
      }),
    );
  });
});

function applicationClient(flags: number) {
  return fakeClient({
    "/users/@me": { id: TSMC.applicationId },
    "/oauth2/applications/@me": { id: TSMC.applicationId, flags },
  }).client;
}

describe("Discord archive structure application intents", () => {
  test("a structure-capturing profile requires the Server Members intent", async () => {
    await expect(
      verifyBotApplication(applicationClient(1 << 18), TSMC),
    ).rejects.toThrow("Server Members intent");
    await expect(
      verifyBotApplication(applicationClient((1 << 18) | (1 << 14)), TSMC),
    ).resolves.toEqual({ botUserId: TSMC.applicationId });
    await expect(
      verifyBotApplication(applicationClient((1 << 18) | (1 << 15)), TSMC),
    ).resolves.toEqual({ botUserId: TSMC.applicationId });
  });

  test("a profile without structure capture needs only Message Content", async () => {
    const glitter = glitterGuildProfile();
    const client = fakeClient({
      "/users/@me": { id: glitter.applicationId },
      "/oauth2/applications/@me": { id: glitter.applicationId, flags: 1 << 18 },
    }).client;
    await expect(verifyBotApplication(client, glitter)).resolves.toEqual({
      botUserId: glitter.applicationId,
    });
  });

  test("rejects a token from another application", async () => {
    const client = fakeClient({
      "/users/@me": { id: "1" },
      "/oauth2/applications/@me": { id: "1", flags: (1 << 18) | (1 << 14) },
    }).client;
    await expect(verifyBotApplication(client, TSMC)).rejects.toThrow(
      "does not match guild profile tsmc",
    );
  });
});
