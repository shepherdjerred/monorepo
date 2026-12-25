import { rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertArchitectureFixtures, checkArchitecture } from "#src/cruise.ts";
import { createTempPackage, writeSource } from "./temp-package.ts";

/**
 * Every case here builds a throwaway package in a temp directory. Nothing in
 * this suite reads or writes the repository it runs from.
 */
let packageRoot = "";

async function write(relativePath: string, contents: string): Promise<void> {
  await writeSource(packageRoot, relativePath, contents);
}

async function check(definition: Record<string, unknown>) {
  return checkArchitecture({ packageRoot, definition });
}

const domainRule = {
  name: "domain-is-pure",
  comment: "the domain must be usable without a transport",
  from: "domain",
  to: ["server"],
};

/** Gives `server` a rule too, so that no layer is reported as open. */
const serverRule = {
  ...domainRule,
  name: "server-serves",
  from: "server",
  to: ["domain"],
};

beforeEach(async () => {
  packageRoot = await createTempPackage();
});

afterEach(async () => {
  await rm(packageRoot, { recursive: true, force: true });
});

describe("nested layers", () => {
  const boundaries = [
    { ...domainRule, to: ["client"] },
    { ...domainRule, name: "riot-fetches", from: "domain/riot" },
  ];
  const others = [
    serverRule,
    { ...serverRule, name: "client-draws", from: "client" },
  ];

  beforeEach(async () => {
    await write("src/client/view.ts", "export const view = 1;\n");
    await write("src/domain/riot/api.ts", "export const api = 1;\n");
  });

  it("holds the nested directory to its own rule and to its parent's", async () => {
    await write(
      "src/domain/riot/api.ts",
      'import "../../server/http.ts";\nimport "../../client/view.ts";\n',
    );
    // The parent may still import what only the nested rule refuses.
    await write("src/domain/rules.ts", 'import "../server/http.ts";\n');

    const result = await check({ boundaries: [...boundaries, ...others] });

    expect(result.errorCount).toBe(2);
    expect(result.report).toContain(
      "riot-fetches: src/domain/riot/api.ts -> src/server/http.ts",
    );
    expect(result.report).toContain(
      "domain-is-pure: src/domain/riot/api.ts -> src/client/view.ts",
    );
  });

  it("proves each rule with its own fixture", async () => {
    const definition = { boundaries };
    await write(
      "architecture-fixtures/domain-is-pure.ts",
      'import "../src/client/view.ts";\n',
    );
    await write(
      "architecture-fixtures/riot-fetches.ts",
      'import "../src/server/http.ts";\n',
    );
    await expect(
      assertArchitectureFixtures({ packageRoot, definition }),
    ).resolves.toBeUndefined();

    // This import breaks the parent's rule, so it proves nothing here.
    await write(
      "architecture-fixtures/riot-fetches.ts",
      'import "../src/client/view.ts";\n',
    );
    await expect(
      assertArchitectureFixtures({ packageRoot, definition }),
    ).rejects.toThrow(/expected negative-domain-is-pure, negative-riot/u);
  });
});

describe("a layer only tests may import", () => {
  const exempt = { ...domainRule, tests: "exempt" };
  const definition = { boundaries: [exempt, serverRule] };
  const importServer = 'import "../server/http.ts";\n';

  it("lets a test import it and refuses product code", async () => {
    await write("src/domain/rules.test.ts", importServer);
    await write("src/domain/rules.spec.tsx", importServer);
    const testsOnly = await check(definition);
    await write("src/domain/rules.test-fixtures.ts", importServer);
    const product = await check(definition);

    expect(testsOnly.report).toBe("");
    expect(product.errorCount).toBe(1);
    expect(product.report).toContain(
      "domain-is-pure: src/domain/rules.test-fixtures.ts -> src/server/http.ts",
    );
  });

  it("rejects a fixture that the exemption lets through", async () => {
    await write(
      "architecture-fixtures/domain-is-pure.test.ts",
      'import "../src/server/http.ts";\n',
    );
    await expect(
      assertArchitectureFixtures({
        packageRoot,
        definition: { boundaries: [exempt] },
      }),
    ).rejects.toThrow(/expected negative-domain-is-pure/u);
  });
});

describe("an exact file as allowed importer", () => {
  const definition = {
    owners: [
      {
        name: "server-for-fixtures",
        comment: "why",
        module: "server",
        allowedFrom: ["domain/intent.test-fixtures.ts"],
      },
    ],
  };
  const importServer = 'import "../server/http.ts";\n';

  beforeEach(async () => {
    await write("src/domain/intent.test-fixtures.ts", importServer);
  });

  it("refuses the product file with the same stem", async () => {
    await write("src/domain/intent.ts", "export const intent = 1;\n");
    const allowed = await check(definition);
    await write("src/domain/intent.ts", importServer);
    // The dots are literal.
    await write("src/domain/intent-test-fixtures.ts", importServer);
    const refused = await check(definition);

    expect(allowed.report).toBe("");
    expect(refused.errorCount).toBe(2);
    expect(refused.report).toContain("src/domain/intent.ts ->");
    expect(refused.report).toContain("src/domain/intent-test-fixtures.ts ->");
  });

  it("fails when the file is gone", async () => {
    await rm(path.join(packageRoot, "src/domain/intent.test-fixtures.ts"));

    const result = await check(definition);

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain(
      'allows the file "domain/intent.test-fixtures.ts", which does not exist',
    );
  });
});

describe("type imports", () => {
  const exempt = { ...domainRule, typeImports: "exempt" };
  const definition = { boundaries: [exempt, serverRule] };

  beforeEach(async () => {
    await write(
      "src/server/http.ts",
      "export const serve = 1;\nexport type Serve = typeof serve;\nexport default serve;\n",
    );
  });

  it.each([
    'import type { Serve } from "../server/http.ts";',
    'import type * as http from "../server/http.ts";',
    'export type { Serve } from "../server/http.ts";',
    'export type * from "../server/http.ts";',
    'export type S = import("../server/http.ts").Serve;',
  ])("allows %s only when it is exempt", async (contents) => {
    await write("src/domain/rules.ts", `${contents}\n`);

    const exempted = await check(definition);
    const enforced = await check({ boundaries: [domainRule, serverRule] });

    expect(exempted.report).toBe("");
    expect(enforced.errorCount).toBe(1);
  });

  it.each([
    'import { serve } from "../server/http.ts";',
    'import { Serve } from "../server/http.ts";',
    'import "../server/http.ts";',
    'import {} from "../server/http.ts";',
    'import { type Serve } from "../server/http.ts";',
    'export { type Serve } from "../server/http.ts";',
    'import serve, { type Serve } from "../server/http.ts";',
    'import type { Serve } from "../server/http.ts";\nimport { serve } from "../server/http.ts";',
    'export * from "../server/http.ts";',
    'export const load = () => import("../server/http.ts");',
    'type S = import("../server/http.ts").Serve;\nexport const load = (): Promise<S> => import("../server/http.ts");',
  ])("refuses %s", async (contents) => {
    await write("src/domain/rules.ts", `${contents}\n`);

    const result = await check(definition);

    expect(result.errorCount).toBeGreaterThan(0);
    expect(result.report).toContain(
      "domain-is-pure: src/domain/rules.ts -> src/server/http.ts",
    );
  });

  it("leaves other rules' type imports refused", async () => {
    await write(
      "src/domain/rules.ts",
      'import type { Serve } from "../server/http.ts";\n',
    );
    const owner = { name: "server-is-owned", comment: "why", module: "server" };

    const result = await check({ ...definition, owners: [owner] });

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain("server-is-owned");
    expect(result.report).not.toContain("domain-is-pure");
  });

  it("rejects a fixture that only imports a type", async () => {
    await write(
      "architecture-fixtures/domain-is-pure.ts",
      'import { serve } from "../src/server/http.ts";\nexport const s = serve;\n',
    );
    await expect(
      assertArchitectureFixtures({
        packageRoot,
        definition: { boundaries: [exempt] },
      }),
    ).resolves.toBeUndefined();

    await write(
      "architecture-fixtures/domain-is-pure.ts",
      'import type { Serve } from "../src/server/http.ts";\nexport type S = Serve;\n',
    );
    await expect(
      assertArchitectureFixtures({
        packageRoot,
        definition: { boundaries: [exempt] },
      }),
    ).rejects.toThrow(/expected negative-domain-is-pure/u);
  });
});
