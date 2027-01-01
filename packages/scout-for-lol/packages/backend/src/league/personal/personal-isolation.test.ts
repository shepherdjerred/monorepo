import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, test } from "vitest";
import {
  MATCH_PREFIX,
  PREMATCH_PREFIX,
  classifyRawObjectKey,
} from "#src/report-store/s3-raw-source.ts";
import {
  createS3PersonalObjectStore,
  newPersonalObject,
} from "./personal-object-store.ts";

/**
 * A saved game must never reach a server: no post, no competition, no report.
 * Everything that leads to one starts with a module outside this folder, so
 * each one this folder uses is listed here. Before adding to the list, check
 * that the module writes no observation, admission, intent, poll position,
 * rank history or main-store row.
 */
const ALLOWED_IMPORTS = new Set([
  "#src/database/index.ts",
  "#src/league/api/client/errors.ts",
  "#src/league/api/client/rate-budget.ts",
  "#src/league/api/client/rate-limiter.ts",
  "#src/league/api/client/riot-client.ts",
  "#src/league/crawl/crawl-config.ts",
  "#src/report-store/s3-raw-source.ts",
  "#src/storage/object-integrity.ts",
]);

const ALLOWED_PACKAGES = new Set([
  "@aws-sdk/client-s3",
  "@scout-for-lol/data",
  "@scout-for-lol/data/league/preserve-raw-json.ts",
  "node:crypto",
  "zod",
]);

/** The only tables this folder reads or writes. */
const ALLOWED_TABLES = new Set([
  "ErasedPuuid",
  "PersonalMatch",
  "PersonalMatchObject",
  "PersonalObjectDeletion",
  "PersonalRequest",
  "RiotAccountPreference",
  "RiotAccountTracking",
]);

/** Every table in the schema, so one added later is covered too. */
async function allTables(): Promise<string[]> {
  const schema = await Bun.file(
    `${import.meta.dirname}/../../../prisma/schema.prisma`,
  ).text();
  return [...schema.matchAll(/^model (\w+) \{$/gmu)].map(
    (match) => match[1] ?? "",
  );
}

const OPERATION =
  "(?:find|create|update|upsert|delete|count|aggregate|groupBy)";

function tablesUsed(text: string, tables: readonly string[]): string[] {
  return tables.filter((table) => {
    const field = table.charAt(0).toLowerCase() + table.slice(1);
    return new RegExp(
      `\\.\\s*${field}\\s*\\.\\s*${OPERATION}|"${table}"`,
      "u",
    ).test(text);
  });
}

async function sources(): Promise<{ name: string; text: string }[]> {
  const names = [
    ...new Bun.Glob("**/*.ts").scanSync({ cwd: import.meta.dirname }),
  ].filter((name) => !name.endsWith(".test.ts"));
  return await Promise.all(
    names.map(async (name) => ({
      name,
      text: await Bun.file(`${import.meta.dirname}/${name}`).text(),
    })),
  );
}

describe("the code that saves a person's own games", () => {
  test("uses only the listed modules and packages", async () => {
    const files = await sources();
    expect(files.length).toBeGreaterThan(3);
    for (const { name, text } of files) {
      const imported = [
        ...text.matchAll(/(?:from |import |import\()"([^"]+)"/gu),
      ].map((match) => match[1] ?? "");
      expect(
        imported.filter(
          (specifier) =>
            !ALLOWED_IMPORTS.has(specifier) &&
            !ALLOWED_PACKAGES.has(specifier) &&
            !/^\.\/[a-z-]+\.ts$/u.test(specifier),
        ),
        name,
      ).toEqual([]);
    }
  });

  test("uses only its own tables", async () => {
    const tables = await allTables();
    expect(tables).toContain("MatchObservation");
    for (const { name, text } of await sources()) {
      expect(
        tablesUsed(text, tables).filter((table) => !ALLOWED_TABLES.has(table)),
        name,
      ).toEqual([]);
    }
  });

  test.each([
    "await db.account.findMany()",
    "await db\n  .account\n  .findMany()",
    'await tx.$queryRaw`SELECT 1 FROM "Account"`',
  ])("would notice %s", async (text) => {
    expect(tablesUsed(text, await allTables())).toEqual(["Account"]);
  });
});

describe("a saved game's file", () => {
  const bytes = new TextEncoder().encode("a game");

  test("is none of the main store's files", () => {
    const { objectKey } = newPersonalObject(bytes);
    expect(objectKey.startsWith("personal/v1/games/")).toBe(true);
    expect(objectKey.startsWith(MATCH_PREFIX)).toBe(false);
    expect(objectKey.startsWith(PREMATCH_PREFIX)).toBe(false);
    expect(classifyRawObjectKey(objectKey)).toBe("ignored");
  });

  test("gets a new name each time, even with the same bytes", () => {
    const [first, second] = [
      newPersonalObject(bytes),
      newPersonalObject(bytes),
    ];
    expect(second.digest).toBe(first.digest);
    expect(second.objectKey).not.toBe(first.objectKey);
  });

  test("is uploaded whole and deleted under that name", async () => {
    const uploads: { method: string; path: string; body: string }[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        uploads.push({
          method: request.method,
          path: new URL(request.url).pathname,
          body: await request.text(),
        });
        return new Response("");
      },
    });
    try {
      const store = createS3PersonalObjectStore(
        new S3Client({
          region: "us-east-1",
          endpoint: `http://127.0.0.1:${server.port?.toString() ?? ""}`,
          forcePathStyle: true,
          credentials: { accessKeyId: "test", secretAccessKey: "test" },
          requestChecksumCalculation: "WHEN_REQUIRED",
        }),
        "bucket",
      );
      const object = newPersonalObject(bytes);
      await store.put(object);
      await store.delete(object.objectKey);
      expect(uploads).toEqual([
        { method: "PUT", path: `/bucket/${object.objectKey}`, body: "a game" },
        { method: "DELETE", path: `/bucket/${object.objectKey}`, body: "" },
      ]);
    } finally {
      await server.stop(true);
    }
  });
});
