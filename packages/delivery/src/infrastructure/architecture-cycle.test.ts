import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkArchitecture,
  defineArchitecture,
} from "@shepherdjerred/architecture";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import architecture from "#architecture";

/**
 * Proves Delivery's `check-architecture` gate can fail on a cycle. Each case
 * cruises a 3-file throwaway package using Delivery's tsconfig and the
 * `delivery-class-at-composition-roots` slice of Delivery's definition (the
 * full definition's other layers/owners are verified by
 * `src/architecture-boundaries.test.ts` and have no files in this minimal tree).
 */
const deliveryRoot = path.resolve(import.meta.dirname, "..", "..");
const cycleDefinition = defineArchitecture({
  ...architecture,
  boundaries: [],
  owners: (architecture.owners ?? []).filter(
    (owner) => owner.name === "delivery-class-at-composition-roots",
  ),
});
let packageRoot = "";

async function write(relativePath: string, contents: string): Promise<void> {
  const absolute = path.join(packageRoot, relativePath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, contents, "utf8");
}

const assembledClass = [
  'import { detail } from "./delivery-read.ts";',
  "",
  "export class Delivery {",
  "  readonly repositoryId = 1;",
  "  detail = detail;",
  "}",
  "",
].join("\n");

beforeEach(async () => {
  // dependency-cruiser reports realpaths; a symlinked temp root would leave
  // every module path absolute and unmatched by any rule.
  packageRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "delivery-architecture-")),
  );
  await copyFile(
    path.join(deliveryRoot, "tsconfig.json"),
    path.join(packageRoot, "tsconfig.json"),
  );
  await write("src/infrastructure/delivery.ts", assembledClass);
});

afterEach(async () => {
  await rm(packageRoot, { recursive: true, force: true });
});

describe("Delivery architecture gate", () => {
  it("fails when an operation imports the assembled class as a type", async () => {
    await write(
      "src/infrastructure/delivery-read.ts",
      [
        'import type { Delivery } from "./delivery.ts";',
        "",
        "export function detail(this: Delivery) {",
        "  return this.repositoryId;",
        "}",
        "",
      ].join("\n"),
    );

    const result = await checkArchitecture({
      packageRoot,
      definition: cycleDefinition,
    });

    expect(result.errorCount).toBeGreaterThan(0);
    expect(result.report).toContain("no-circular");
    expect(result.report).toContain("src/infrastructure/delivery.ts");
    expect(result.report).toContain("src/infrastructure/delivery-read.ts");
  });

  it("passes when the operation types `this` as the leaf context", async () => {
    await write(
      "src/infrastructure/delivery-context.ts",
      "export type DeliveryContext = { readonly repositoryId: number };\n",
    );
    await write(
      "src/infrastructure/delivery-read.ts",
      [
        'import type { DeliveryContext } from "./delivery-context.ts";',
        "",
        "export function detail(this: DeliveryContext) {",
        "  return this.repositoryId;",
        "}",
        "",
      ].join("\n"),
    );

    const result = await checkArchitecture({
      packageRoot,
      definition: cycleDefinition,
    });

    expect(result.errorCount).toBe(0);
    expect(result.modulesCruised).toBe(3);
  });
});
