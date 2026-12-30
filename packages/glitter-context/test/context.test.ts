import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  GLITTER_CONTEXT_DEFAULT_BUCKET,
  GLITTER_CONTEXT_DEFAULT_ENDPOINT,
  GLITTER_CONTEXT_DEFAULT_PREFIX,
  GLITTER_CONTEXT_DEFAULT_REGION,
  createFriendContextResolver,
  createSignedGlitterContextStore,
  loadGlitterContextFromDir,
  loadGlitterContextFromS3,
  loadGlitterContextFromStore,
  loadGlitterGraphFromDir,
  loadGlitterGraphFromS3,
  loadGlitterGraphFromStore,
  parseGlitterContextBundle,
  parseGlitterGraphBundle,
  publishGlitterContextToS3,
  publishGlitterContextToStore,
  resolveGlitterContextS3ConfigFromEnv,
  styleCardToPromptContext,
  type GlitterContextObjectStore,
} from "#src/index.ts";
import {
  SYNTHETIC_FIXTURES_DIR,
  loadSyntheticGlitterContext,
  loadSyntheticGlitterGraph,
} from "#src/fixtures.ts";
import {
  GlitterContextManifestSchema,
  PeopleDocumentSchema,
  RelationshipsDocumentSchema,
  StyleCardV2Schema,
} from "#src/schema.ts";

function createV2StyleCard() {
  return {
    schemaVersion: 2,
    author: "Test Person",
    coverage: {
      source_snapshot_sha256: "a".repeat(64),
      corpus: {
        messages: 45,
        date_range: {
          start: "2021-01-01T00:00:00.000Z",
          end: "2026-07-29T00:00:00.000Z",
        },
      },
      evidence: {
        safe_messages: 42,
        summarized_messages: 42,
        chunks: 2,
        direct_recent_messages: 42,
        date_range: {
          start: "2021-01-01T00:00:00.000Z",
          end: "2026-07-29T00:00:00.000Z",
        },
        strategy: "all-safe-monthly-chunks-plus-latest-500",
      },
      notes: "Complete safe evidence.",
    },
    voice: ["direct"],
    style_markers: ["marker"],
    topics: ["topic"],
    relationships: ["relationship"],
    behaviors: ["behavior"],
    personality: ["personality"],
    humor_or_tone: ["tone"],
    quotes: Array.from({ length: 20 }, (_, index) => `quote-${String(index)}`),
    summary: "summary",
    likes_dislikes: ["likes"],
    league: { roles: ["mid"] },
    other_games: ["game"],
    how_to_mimic: ["mimic"],
    sample_messages: Array.from(
      { length: 30 },
      (_, index) => `sample-${String(index)}`,
    ),
    situational_examples: {
      provenance: "synthetic",
      happy_or_excited: ["happy-1", "happy-2", "happy-3"],
      angry_or_frustrated: ["angry-1", "angry-2", "angry-3"],
      sad_or_disappointed: ["sad-1", "sad-2", "sad-3"],
      supportive_or_caring: ["support-1", "support-2", "support-3"],
      playful_or_teasing: ["playful-1", "playful-2", "playful-3"],
      neutral_or_logistical: ["neutral-1", "neutral-2", "neutral-3"],
    },
    concerns: ["human review required"],
  };
}

function createMemoryStore(): {
  objects: Map<string, Uint8Array>;
  store: GlitterContextObjectStore;
} {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    store: {
      getObjectBytes: (key) => Promise.resolve(objects.get(key)),
      putObjectBytes: (key, body) => {
        objects.set(key, new Uint8Array(body));
        return Promise.resolve();
      },
    },
  };
}

function createMockS3Fetch(
  objects: Map<string, Uint8Array>,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const segments = url.pathname.replace(/^\/+/u, "").split("/");
    const key = segments
      .slice(1)
      .map((segment) => decodeURIComponent(segment))
      .join("/");
    if (request.method === "GET") {
      const bytes = objects.get(key);
      if (bytes === undefined) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (request.method === "PUT") {
      objects.set(key, new Uint8Array(await request.arrayBuffer()));
      return new Response("", { status: 200 });
    }
    return new Response("Method Not Allowed", { status: 405 });
  };
}

describe("Glitter context synthetic fixtures and bundle parsing", () => {
  test("loads synthetic fixtures from disk and resolves aliases, relationships, and style cards", async () => {
    const bundle = await loadSyntheticGlitterContext();

    expect(bundle.listStyleCardNames()).toEqual(["alice", "bob"]);
    expect(bundle.getPerson("Ace")?.id).toBe("alice");
    expect(bundle.getPerson("Bobby")?.id).toBe("bob");
    expect(bundle.getPerson("Chuck")?.id).toBe("charlie");
    expect(bundle.getPerson("Crew")?.kind).toBe("group");
    expect(bundle.getPerson("nobody")).toBeUndefined();

    expect(bundle.getStyleCard("Ace")?.author).toBe("Alice");
    expect(bundle.getStyleCard("nobody")).toBeUndefined();
    expect(bundle.getStylePromptContext("alice")?.quotes).toHaveLength(20);
    expect(bundle.getStylePromptContext("bob")).toBeUndefined();
    expect(bundle.getStylePromptContext("nobody")).toBeUndefined();

    const history = bundle.getRelationshipHistory("alice", "bob");
    expect(history.map((event) => event.label)).toEqual([
      "Roommates",
      "Neighbors",
    ]);
    expect(history.map((event) => event.status)).toEqual([
      "historical",
      "current",
    ]);
    expect(bundle.getRelationshipHistory("bob", "alice")).toHaveLength(2);
    expect(bundle.relationshipContextText()).toContain(
      "Alice ↔ Bob (Neighbors)",
    );
    expect(bundle.relationshipContextText()).toContain(
      "Alice → Example Crew (Member)",
    );
  });

  test("assembles bounded just-in-time context from a loaded bundle", async () => {
    const bundle = await loadSyntheticGlitterContext();
    expect(bundle.resolvePersonReference("ace")).toMatchObject({
      status: "matched",
      person: { id: "alice" },
    });

    const context = bundle.getFriendContext({
      message: "What happened with Alice and Bob at Summit Trail?",
      characterBudget: 4000,
      maxLoreSections: 4,
    });
    expect(context.people.map(({ person }) => person.id)).toEqual([
      "alice",
      "bob",
    ]);
    expect(
      context.loreSections.some(({ markdown }) =>
        markdown.includes("Summit Trail"),
      ),
    ).toBe(true);
    expect(context.characterCount).toBe(context.contextText.length);
    expect(context.contextText).not.toBe(bundle.friendGroupHistory);
  });

  test("loads graph-only subset from directory and rejects missing files", async () => {
    const graph = await loadSyntheticGlitterGraph();
    expect(graph.people.map((person) => person.id)).toEqual([
      "alice",
      "bob",
      "charlie",
      "group-example",
    ]);
    expect(graph.currentRelationships).toHaveLength(2);

    const directGraph = await loadGlitterGraphFromDir(SYNTHETIC_FIXTURES_DIR);
    expect(directGraph.people).toEqual(graph.people);

    const emptyDir = await mkdtemp(path.join(tmpdir(), "glitter-ctx-empty-"));
    try {
      await expect(loadGlitterContextFromDir(emptyDir)).rejects.toThrow(
        "Glitter context file not found",
      );
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
  });

  test("rejects unknown cross-references across relationships, style cards, and generation state", async () => {
    const bundle = await loadSyntheticGlitterContext();

    expect(() =>
      parseGlitterGraphBundle({
        peopleDocument: bundle.peopleDocument,
        relationshipsDocument: {
          ...bundle.relationshipsDocument,
          events: [
            {
              ...bundle.relationshipsDocument.events[0],
              id: "bad-rel",
              targetId: "ghost",
              supersedesEventId: null,
            },
          ],
        },
      }),
    ).toThrow("references an unknown person");

    expect(() =>
      parseGlitterContextBundle({
        peopleDocument: bundle.peopleDocument,
        relationshipsDocument: bundle.relationshipsDocument,
        loreDocument: bundle.loreDocument,
        generationStateDocument: bundle.generationStateDocument,
        styleCards: {
          ...bundle.styleCards,
          ghost: createV2StyleCard(),
        },
      }),
    ).toThrow("style card references an unknown person: ghost");

    expect(() =>
      parseGlitterContextBundle({
        peopleDocument: bundle.peopleDocument,
        relationshipsDocument: bundle.relationshipsDocument,
        loreDocument: bundle.loreDocument,
        generationStateDocument: {
          ...bundle.generationStateDocument,
          people: [
            {
              personId: "ghost",
              lastMessageId: null,
              sourceSnapshotChecksum: null,
              messageCount: 0,
              refreshedAt: null,
            },
          ],
        },
        styleCards: bundle.styleCards,
      }),
    ).toThrow("generation state references an unknown person: ghost");
  });
});

describe("Glitter context V2 style-card validation", () => {
  test("validates V2 cardinality and projects the complete prompt context", () => {
    const styleCard = StyleCardV2Schema.parse(createV2StyleCard());
    const context = styleCardToPromptContext(styleCard);

    expect(context?.quotes).toHaveLength(20);
    expect(context?.quotes.at(-1)).toBe("quote-19");
    expect(context?.sample_messages).toHaveLength(30);
    expect(context?.sample_messages.at(-1)).toBe("sample-29");
    expect(context?.situational_examples.neutral_or_logistical.at(-1)).toBe(
      "neutral-3",
    );
    expect(context).not.toHaveProperty("schemaVersion");
    expect(context).not.toHaveProperty("coverage");
  });

  test("rejects incomplete V2 evidence collections", () => {
    const styleCard = createV2StyleCard();

    expect(
      StyleCardV2Schema.safeParse({
        ...styleCard,
        quotes: styleCard.quotes.slice(1),
      }).success,
    ).toBe(false);
    expect(
      StyleCardV2Schema.safeParse({
        ...styleCard,
        sample_messages: styleCard.sample_messages.slice(1),
      }).success,
    ).toBe(false);
    expect(
      StyleCardV2Schema.safeParse({
        ...styleCard,
        situational_examples: {
          ...styleCard.situational_examples,
          happy_or_excited: ["happy-1", "happy-2"],
        },
      }).success,
    ).toBe(false);
  });
});

describe("Glitter context S3 store and manifest verification", () => {
  test("resolves S3 config from env and fails loudly when credentials are missing", () => {
    expect(() => resolveGlitterContextS3ConfigFromEnv({})).toThrow(
      "Missing Glitter context S3 credentials",
    );

    const temporalEnv = resolveGlitterContextS3ConfigFromEnv({
      DISCORD_ARCHIVE_S3_ENDPOINT: "http://seaweedfs.local:8333",
      DISCORD_ARCHIVE_S3_ACCESS_KEY_ID: "key-temporal",
      DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY: "secret-temporal",
      GLITTER_CORPUS_S3_BUCKET: "custom-bucket",
    });
    expect(temporalEnv).toEqual({
      endpoint: "http://seaweedfs.local:8333",
      bucket: "custom-bucket",
      prefix: GLITTER_CONTEXT_DEFAULT_PREFIX,
      region: GLITTER_CONTEXT_DEFAULT_REGION,
      accessKeyId: "key-temporal",
      secretAccessKey: "secret-temporal",
      forcePathStyle: true,
    });

    const explicitEnv = resolveGlitterContextS3ConfigFromEnv({
      GLITTER_CONTEXT_S3_ACCESS_KEY_ID: "key-explicit",
      GLITTER_CONTEXT_S3_SECRET_ACCESS_KEY: "secret-explicit",
      GLITTER_CONTEXT_S3_SESSION_TOKEN: "session-token",
    });
    expect(explicitEnv).toMatchObject({
      endpoint: GLITTER_CONTEXT_DEFAULT_ENDPOINT,
      bucket: GLITTER_CONTEXT_DEFAULT_BUCKET,
      sessionToken: "session-token",
    });
  });

  test("publishes snapshot + current manifests and verifies round-trip loads via signed S3 requests", async () => {
    const fixture = await loadSyntheticGlitterContext();
    const objects = new Map<string, Uint8Array>();
    const config = {
      endpoint: "https://s3.example.test",
      bucket: "glitter-discord-corpus",
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
      fetch: createMockS3Fetch(objects),
    };

    const published = await publishGlitterContextToS3({
      ...config,
      bundle: {
        peopleDocument: fixture.peopleDocument,
        relationshipsDocument: fixture.relationshipsDocument,
        loreDocument: fixture.loreDocument,
        generationStateDocument: fixture.generationStateDocument,
        styleCards: fixture.styleCards,
      },
      version: "2026-12-30T00-00-00Z",
      uploadedAt: "2026-12-30T00:00:00.000Z",
      source: "unit-test",
    });

    expect(published.snapshotPrefix).toBe(
      "context/snapshots/2026-12-30T00-00-00Z",
    );
    expect(published.currentPrefix).toBe("context/current");
    expect(Object.keys(published.manifest.files).toSorted()).toEqual([
      "generation-state.json",
      "lore.json",
      "people.json",
      "relationships.json",
      "style-cards/alice_style.json",
      "style-cards/bob_style.json",
    ]);

    const loaded = await loadGlitterContextFromS3(config);
    expect(loaded.manifest.version).toBe("2026-12-30T00-00-00Z");
    expect(loaded.listStyleCardNames()).toEqual(["alice", "bob"]);
    expect(loaded.people).toEqual(fixture.people);

    const loadedGraph = await loadGlitterGraphFromS3(config);
    expect(loadedGraph.people).toEqual(fixture.people);
    expect(loadedGraph.currentRelationships).toEqual(
      fixture.currentRelationships,
    );
  });
});

describe("Glitter context S3 failure modes and schema uniqueness", () => {
  test("fails closed on missing manifest, missing files, corrupted bytes, unexpected entries, and readback errors", async () => {
    const fixture = await loadSyntheticGlitterContext();
    const { objects, store } = createMemoryStore();

    await expect(loadGlitterContextFromStore({ store })).rejects.toThrow(
      "Missing Glitter context manifest",
    );

    await publishGlitterContextToStore({
      store,
      bundle: {
        peopleDocument: fixture.peopleDocument,
        relationshipsDocument: fixture.relationshipsDocument,
        loreDocument: fixture.loreDocument,
        generationStateDocument: fixture.generationStateDocument,
        styleCards: fixture.styleCards,
      },
      version: "v1",
      uploadedAt: "2026-12-30T00:00:00.000Z",
      source: "unit-test",
    });

    // Tamper with people.json bytes -> checksum mismatch
    const originalPeople = objects.get("context/current/people.json");
    objects.set(
      "context/current/people.json",
      new TextEncoder().encode('{"tampered":true}'),
    );
    await expect(loadGlitterGraphFromStore({ store })).rejects.toThrow(
      "Checksum mismatch",
    );
    if (originalPeople !== undefined) {
      objects.set("context/current/people.json", originalPeople);
    }

    // Delete people.json -> missing object
    objects.delete("context/current/people.json");
    await expect(loadGlitterGraphFromStore({ store })).rejects.toThrow(
      "Missing Glitter context object",
    );
    if (originalPeople !== undefined) {
      objects.set("context/current/people.json", originalPeople);
    }

    // Corrupt manifest JSON
    const originalManifest = objects.get("context/current/manifest.json");
    objects.set(
      "context/current/manifest.json",
      new TextEncoder().encode("{not-json"),
    );
    await expect(loadGlitterContextFromStore({ store })).rejects.toThrow(
      "Invalid JSON",
    );

    // Unexpected file in manifest
    if (originalManifest !== undefined) {
      const parsed = GlitterContextManifestSchema.parse(
        JSON.parse(new TextDecoder().decode(originalManifest)),
      );
      const filesWithUnexpected = {
        ...parsed.files,
        "unexpected.json": {
          sha256: "a".repeat(64),
          bytes: 2,
        },
      };
      objects.set(
        "context/current/manifest.json",
        new TextEncoder().encode(
          JSON.stringify({ ...parsed, files: filesWithUnexpected }),
        ),
      );
      await expect(loadGlitterContextFromStore({ store })).rejects.toThrow(
        "Unexpected file in Glitter context manifest",
      );

      // Missing required core file in manifest
      const { "lore.json": _omittedLore, ...filesWithoutLore } = parsed.files;
      objects.set(
        "context/current/manifest.json",
        new TextEncoder().encode(
          JSON.stringify({ ...parsed, files: filesWithoutLore }),
        ),
      );
      await expect(loadGlitterContextFromStore({ store })).rejects.toThrow(
        "is missing required file lore.json",
      );
    }

    // Read-only store refuses writes
    const readOnlyStore: GlitterContextObjectStore = {
      getObjectBytes: () => Promise.resolve(undefined),
    };
    await expect(
      publishGlitterContextToStore({
        store: readOnlyStore,
        bundle: {
          peopleDocument: fixture.peopleDocument,
          relationshipsDocument: fixture.relationshipsDocument,
          loreDocument: fixture.loreDocument,
          generationStateDocument: fixture.generationStateDocument,
          styleCards: fixture.styleCards,
        },
        version: "v2",
        uploadedAt: "2026-12-30T00:00:00.000Z",
        source: "unit-test",
      }),
    ).rejects.toThrow("does not support writes");

    // Signed store HTTP 404 + error handling
    const missingStore = createSignedGlitterContextStore({
      endpoint: "https://s3.example.test",
      bucket: "glitter-discord-corpus",
      accessKeyId: "k",
      secretAccessKey: "s",
      fetch: async () => new Response("Not Found", { status: 404 }),
    });
    expect(await missingStore.getObjectBytes("missing.json")).toBeUndefined();

    const errorStore = createSignedGlitterContextStore({
      endpoint: "https://s3.example.test",
      bucket: "glitter-discord-corpus",
      accessKeyId: "k",
      secretAccessKey: "s",
      fetch: async () => new Response("AccessDenied", { status: 403 }),
    });
    await expect(errorStore.getObjectBytes("k")).rejects.toThrow("HTTP 403");
    await expect(
      errorStore.putObjectBytes?.("k", new Uint8Array([1]), "application/json"),
    ).rejects.toThrow("HTTP 403");

    // Readback disappearance and corruption after write
    const vanishingStore: GlitterContextObjectStore = {
      getObjectBytes: () => Promise.resolve(undefined),
      putObjectBytes: () => Promise.resolve(),
    };
    await expect(
      publishGlitterContextToStore({
        store: vanishingStore,
        bundle: {
          peopleDocument: fixture.peopleDocument,
          relationshipsDocument: fixture.relationshipsDocument,
          loreDocument: fixture.loreDocument,
          generationStateDocument: fixture.generationStateDocument,
          styleCards: fixture.styleCards,
        },
        version: "v3",
        uploadedAt: "2026-12-30T00:00:00.000Z",
        source: "unit-test",
      }),
    ).rejects.toThrow("disappeared after write");

    const corruptingStore: GlitterContextObjectStore = {
      getObjectBytes: () =>
        Promise.resolve(new TextEncoder().encode('{"corrupted":true}')),
      putObjectBytes: () => Promise.resolve(),
    };
    await expect(
      publishGlitterContextToStore({
        store: corruptingStore,
        bundle: {
          peopleDocument: fixture.peopleDocument,
          relationshipsDocument: fixture.relationshipsDocument,
          loreDocument: fixture.loreDocument,
          generationStateDocument: fixture.generationStateDocument,
          styleCards: fixture.styleCards,
        },
        version: "v4",
        uploadedAt: "2026-12-30T00:00:00.000Z",
        source: "unit-test",
      }),
    ).rejects.toThrow("readback mismatch");
  });
});

describe("Glitter context schema uniqueness", () => {
  test("enforces unique people, aliases, Discord IDs, relationship IDs, and resolver entrypoint", async () => {
    const fixture = await loadSyntheticGlitterContext();
    const resolver = createFriendContextResolver({
      peopleDocument: fixture.peopleDocument,
      relationshipsDocument: fixture.relationshipsDocument,
      loreDocument: fixture.loreDocument,
    });
    expect(resolver.resolvePersonReference("alice")).toMatchObject({
      status: "matched",
      person: { id: "alice" },
    });

    const firstPerson = fixture.peopleDocument.people[0];
    if (firstPerson === undefined) {
      throw new Error("missing synthetic fixture person");
    }
    expect(
      PeopleDocumentSchema.safeParse({
        schemaVersion: 1,
        people: [firstPerson, firstPerson],
      }).success,
    ).toBe(false);
    expect(
      PeopleDocumentSchema.safeParse({
        schemaVersion: 1,
        people: [
          firstPerson,
          { ...firstPerson, id: "alice-two", displayName: "Alice Two" },
        ],
      }).success,
    ).toBe(false);
    expect(
      PeopleDocumentSchema.safeParse({
        schemaVersion: 1,
        people: [
          firstPerson,
          {
            ...firstPerson,
            id: "alice-two",
            displayName: "Alice Two",
            aliases: [],
          },
        ],
      }).success,
    ).toBe(false);

    const firstEvent = fixture.relationshipsDocument.events[0];
    if (firstEvent === undefined) {
      throw new Error("missing synthetic fixture event");
    }
    expect(
      RelationshipsDocumentSchema.safeParse({
        schemaVersion: 1,
        events: [firstEvent, firstEvent],
      }).success,
    ).toBe(false);
    expect(
      RelationshipsDocumentSchema.safeParse({
        schemaVersion: 1,
        events: [{ ...firstEvent, supersedesEventId: "nonexistent-event" }],
      }).success,
    ).toBe(false);
  });
});
