import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  findPrismaSchemaFailures,
  owningPackage,
  prismaBinary,
  selectSchemas,
  trackedPrismaSchemas,
} from "./check-prisma-schemas.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

const FORMATTED = `datasource db {
  provider = "postgresql"
}

model Thing {
  id   Int    @id
  name String
}
`;

const UNFORMATTED = `datasource db {
  provider = "postgresql"
}

model Thing {
id Int @id
  name String
}
`;

const INVALID = `datasource db {
  provider = "postgresql"
}

model Thing {
  id   Int    @id
  name Missing
}
`;

describe("selectSchemas", () => {
  test("keeps first-party schemas and drops the sandbox and other files", () => {
    expect(
      selectSchemas([
        "packages/b/prisma/schema.prisma",
        "sandbox/poc/x/prisma/schema.prisma",
        "packages/a/prisma/schema.prisma",
        "packages/a/README.md",
      ]),
    ).toEqual([
      "packages/a/prisma/schema.prisma",
      "packages/b/prisma/schema.prisma",
    ]);
  });
});

test("uses Bun's native Windows Prisma shim only on Windows", async () => {
  const owner = await mkdtemp(path.join(tmpdir(), "prisma-bin-"));
  try {
    const bin = path.join(owner, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    const unix = path.join(bin, "prisma");
    await writeFile(unix, "unix");
    await writeFile(`${unix}.bunx`, "shim metadata");
    await expect(prismaBinary(owner, "win32")).rejects.toThrow("prisma.exe");
    await writeFile(`${unix}.exe`, "windows");
    expect(await prismaBinary(owner, "win32")).toBe(`${unix}.exe`);
    expect(await prismaBinary(owner, "darwin")).toBe(unix);
    expect(await prismaBinary(owner, "linux")).toBe(unix);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

describe("repository schemas", () => {
  test("are tracked, owned by a package that installs prisma, and clean", async () => {
    const schemas = await trackedPrismaSchemas(REPO_ROOT);
    expect(schemas.length).toBeGreaterThan(0);
    for (const schema of schemas) {
      await prismaBinary(await owningPackage(REPO_ROOT, schema));
    }
    expect(await findPrismaSchemaFailures(REPO_ROOT, schemas)).toEqual([]);
  }, 120_000);
});

describe("findPrismaSchemaFailures", () => {
  let root = "";

  beforeAll(async () => {
    const schemas = await trackedPrismaSchemas(REPO_ROOT);
    const first = schemas[0];
    if (first === undefined) throw new Error("no tracked Prisma schema");
    const owner = await owningPackage(REPO_ROOT, first);

    root = await mkdtemp(path.join(tmpdir(), "prisma-check-"));
    await writeFile(path.join(root, "package.json"), '{"name":"fixture"}\n');
    // Keep Bun's native Windows executable and its companion .bunx together.
    await symlink(
      path.join(owner, "node_modules"),
      path.join(root, "node_modules"),
      "junction",
    );
    for (const [name, text] of [
      ["formatted", FORMATTED],
      ["unformatted", UNFORMATTED],
      ["invalid", INVALID],
    ] as const) {
      await mkdir(path.join(root, name, "prisma"), { recursive: true });
      await writeFile(path.join(root, name, "prisma", "schema.prisma"), text);
    }
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("passes a formatted valid schema", async () => {
    expect(
      await findPrismaSchemaFailures(root, ["formatted/prisma/schema.prisma"]),
    ).toEqual([]);
  }, 60_000);

  test("fails an unformatted schema on `prisma format --check`", async () => {
    const failures = await findPrismaSchemaFailures(root, [
      "unformatted/prisma/schema.prisma",
    ]);
    expect(failures.map((f) => f.command)).toEqual(["prisma format --check"]);
    expect(failures[0]?.output).toContain("unformatted");
  }, 60_000);

  test("fails an invalid schema on `prisma validate`", async () => {
    const failures = await findPrismaSchemaFailures(root, [
      "invalid/prisma/schema.prisma",
    ]);
    expect(failures.map((f) => f.command)).toContain("prisma validate");
  }, 60_000);
});
