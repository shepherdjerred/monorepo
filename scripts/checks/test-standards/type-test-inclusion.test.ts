import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  typecheckProjects,
  typeTestViolations,
} from "./type-test-inclusion.ts";

const COMPILE = "bun --no-install run tsrs --noEmit";

let root = "";

async function write(file: string, contents: string): Promise<void> {
  const target = path.join(root, file);
  await mkdir(path.dirname(target), { recursive: true });
  await Bun.write(target, contents);
}

async function writeConfig(file: string, config: object): Promise<void> {
  await write(file, JSON.stringify(config));
}

function check(files: string[], typecheck: string | undefined): string[] {
  return typeTestViolations(root, files, [{ directory: "pkg", typecheck }]);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "type-test-inclusion-"));
  await write("pkg/src/index.ts", "export const value = 1;\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("type test inclusion", () => {
  test("reports a type test outside every include", async () => {
    await writeConfig("pkg/tsconfig.json", { include: ["src/**/*"] });
    await write("pkg/test/orphan.test-d.ts", "export {};\n");
    await write("pkg/src/kept.test-d.ts", "export {};\n");

    const violations = check(
      ["pkg/src/kept.test-d.ts", "pkg/test/orphan.test-d.ts"],
      COMPILE,
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("pkg/test/orphan.test-d.ts");
  });

  test("honors exclude, extends and the script's --project", async () => {
    await writeConfig("base.json", {
      compilerOptions: { noEmit: true },
      include: ["pkg/src/**/*"],
      exclude: ["pkg/src/**/*.test-d.ts"],
    });
    await writeConfig("pkg/tsconfig.json", { extends: "../base.json" });
    await writeConfig("pkg/tsconfig.types.json", { include: ["src/**/*"] });
    await write("pkg/src/pin.test-d.ts", "export {};\n");
    const files = ["pkg/src/pin.test-d.ts"];

    expect(check(files, COMPILE)).toHaveLength(1);
    expect(
      check(files, `${COMPILE} && ${COMPILE} -p tsconfig.types.json`),
    ).toEqual([]);
  });

  test("follows references only for a build", async () => {
    await writeConfig("pkg/tsconfig.json", {
      files: [],
      references: [{ path: "./src" }],
    });
    await writeConfig("pkg/src/tsconfig.json", { include: ["**/*"] });
    await write("pkg/src/pin.test-d.ts", "export {};\n");
    const files = ["pkg/src/pin.test-d.ts"];

    expect(check(files, "tsc --noEmit")).toHaveLength(1);
    expect(check(files, "tsc --build")).toEqual([]);
  });

  test("reports a type test in a workspace that never type-checks", async () => {
    await writeConfig("pkg/tsconfig.json", { include: ["src/**/*"] });
    await write("pkg/src/pin.test-d.ts", "export {};\n");

    expect(check(["pkg/src/pin.test-d.ts"], undefined)).toHaveLength(1);
    expect(check(["pkg/src/pin.test-d.ts"], "go vet ./...")).toHaveLength(1);
  });

  test("fails on a tsconfig it cannot read", async () => {
    await writeConfig("pkg/tsconfig.json", { extends: "./missing.json" });
    await write("pkg/src/pin.test-d.ts", "export {};\n");

    expect(() => check(["pkg/src/pin.test-d.ts"], COMPILE)).toThrow(
      "missing.json",
    );
  });

  test("reads every compiler spelling in use", () => {
    expect(
      typecheckProjects(
        "astro check && bun --no-install run tsrs --project src/client/tsconfig.json --noEmit",
      ),
    ).toEqual([
      { config: "tsconfig.json", build: false },
      { config: "src/client/tsconfig.json", build: false },
    ]);
    expect(
      typecheckProjects("bunx --no-install @typescript/native --noEmit"),
    ).toEqual([{ config: "tsconfig.json", build: false }]);
    expect(typecheckProjects("mise exec -- cargo check --workspace")).toEqual(
      [],
    );
  });
});
