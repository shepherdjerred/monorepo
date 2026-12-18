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
import { checkArchitecture } from "@shepherdjerred/architecture";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import architecture from "#architecture";

/**
 * Proves Delivery's `check-architecture` gate can fail. Each case cruises a
 * throwaway package that uses Delivery's own definition and tsconfig and
 * reproduces the shape of the cycle this gate exists to prevent: an operation
 * module typing `this` as the assembled class that imports it.
 */
const deliveryRoot = path.resolve(import.meta.dirname, "..", "..");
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
      definition: architecture,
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
      definition: architecture,
    });

    expect(result.errorCount).toBe(0);
    expect(result.modulesCruised).toBe(3);
  });
});
