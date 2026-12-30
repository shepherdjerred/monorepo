import path from "node:path";

import { describe, expect, test } from "vitest";

import { trackedPrismaSchemas } from "./check-prisma-schemas.ts";
import {
  evaluateFkIndexRatchet,
  findUnindexedForeignKeys,
  FK_INDEX_BASELINE_PATH,
  formatFkIndexBaseline,
  isPostgresqlSchema,
  parseFkIndexBaseline,
} from "./fk-index-ratchet.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

describe("isPostgresqlSchema", () => {
  test("detects postgresql datasources and excludes sqlite", () => {
    expect(
      isPostgresqlSchema(`datasource db {
  provider = "postgresql"
}`),
    ).toBe(true);
    expect(
      isPostgresqlSchema(`datasource db {
  provider = "sqlite"
}`),
    ).toBe(false);
    expect(
      isPostgresqlSchema(`datasource db {
  // provider = "postgresql"
  provider = "sqlite"
}`),
    ).toBe(false);
  });
});

describe("findUnindexedForeignKeys", () => {
  test("flags a newly added unindexed single-column FK", () => {
    const schema = `datasource db {
  provider = "postgresql"
}

model User {
  id    String @id
  posts Post[]
}

model Post {
  id       String @id
  authorId String
  author   User   @relation(fields: [authorId], references: [id])
}
`;
    expect(
      findUnindexedForeignKeys("pkg/prisma/schema.prisma", schema),
    ).toEqual(["pkg/prisma/schema.prisma::Post.author(authorId)"]);
  });

  test("passes when single-column FK is covered by @@index, @@unique, @@id, @unique, or @id", () => {
    const schema = `model Child {
  id         String @id
  aId        String
  a          Parent @relation("a", fields: [aId], references: [id])
  bId        String
  b          Parent @relation("b", fields: [bId], references: [id])
  cId        String @unique
  c          Parent @relation("c", fields: [cId], references: [id])
  dId        String
  d          Parent @relation("d", fields: [dId], references: [id])
  createdAt  DateTime

  @@index([aId(sort: Desc), createdAt])
  @@unique([bId, createdAt])
  @@index(fields: [dId], map: "idx_d")
}

model OneToOne {
  userId String @id
  user   Parent @relation(fields: [userId], references: [id])
}
`;
    expect(
      findUnindexedForeignKeys("pkg/prisma/schema.prisma", schema),
    ).toEqual([]);
  });

  test("fails when FK column is not the leading column of an index", () => {
    const schema = `model Post {
  id       String @id
  tenantId String
  authorId String
  author   User   @relation(fields: [authorId], references: [id])

  @@index([tenantId, authorId])
}
`;
    expect(
      findUnindexedForeignKeys("pkg/prisma/schema.prisma", schema),
    ).toEqual(["pkg/prisma/schema.prisma::Post.author(authorId)"]);
  });

  test("checks composite FKs against leading index columns regardless of prefix order", () => {
    const schema = `model Item {
  id       String @id
  tenantId String
  stateId  String
  otherId  String
  state    State  @relation(fields: [stateId, tenantId], references: [id, tenantId])
  other    Other  @relation(fields: [otherId, tenantId], references: [id, tenantId])

  @@index([tenantId, stateId, id])
  @@index([otherId, id])
}
`;
    expect(
      findUnindexedForeignKeys("pkg/prisma/schema.prisma", schema),
    ).toEqual(["pkg/prisma/schema.prisma::Item.other(otherId,tenantId)"]);
  });

  test("ignores commented-out @@index directives", () => {
    const schema = `model Post {
  id       String @id
  authorId String
  author   User   @relation(fields: [authorId], references: [id])

  // @@index([authorId])
  /* @@index([authorId]) */
}
`;
    expect(
      findUnindexedForeignKeys("pkg/prisma/schema.prisma", schema),
    ).toEqual(["pkg/prisma/schema.prisma::Post.author(authorId)"]);
  });
});

describe("evaluateFkIndexRatchet", () => {
  test("passes on exact match, fails on new unindexed FK, and fails on stale baseline entry", () => {
    const baseline = ["a::M.r(x)", "b::N.s(y)"];
    expect(
      evaluateFkIndexRatchet(["a::M.r(x)", "b::N.s(y)"], baseline),
    ).toEqual({
      unindexedNew: [],
      staleBaseline: [],
    });

    expect(
      evaluateFkIndexRatchet(["a::M.r(x)", "b::N.s(y)", "c::P.t(z)"], baseline),
    ).toEqual({
      unindexedNew: ["c::P.t(z)"],
      staleBaseline: [],
    });

    expect(evaluateFkIndexRatchet(["a::M.r(x)"], baseline)).toEqual({
      unindexedNew: [],
      staleBaseline: ["b::N.s(y)"],
    });
  });

  test("round-trips baseline formatting and parsing", () => {
    const formatted = formatFkIndexBaseline([
      "b::B.f(b)",
      "a::A.f(a)",
      "a::A.f(a)",
    ]);
    expect(parseFkIndexBaseline(formatted)).toEqual(["a::A.f(a)", "b::B.f(b)"]);
  });
});

describe("repository Prisma FK-index baseline", () => {
  test("matches live tracked schemas with zero new unindexed FKs and zero stale entries", async () => {
    const schemas = await trackedPrismaSchemas(REPO_ROOT);
    const perSchema = await Promise.all(
      schemas.map(async (schema) =>
        findUnindexedForeignKeys(
          schema,
          await Bun.file(path.join(REPO_ROOT, schema)).text(),
        ),
      ),
    );
    const actual = perSchema.flat().toSorted();
    const baseline = parseFkIndexBaseline(
      await Bun.file(path.join(REPO_ROOT, FK_INDEX_BASELINE_PATH)).text(),
    );
    expect(evaluateFkIndexRatchet(actual, baseline)).toEqual({
      unindexedNew: [],
      staleBaseline: [],
    });
  });
});
