import { expect, test } from "vitest";
import { mkdtemp, mkdir, copyFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { parseImageTargetsPolicy } from "./image-targets.ts";

test("image target policy rejects malformed and duplicate declarations", () => {
  expect(
    parseImageTargetsPolicy({
      schemaVersion: 1,
      applications: { app: "owner" },
      infrastructure: ["infra"],
    }),
  ).toEqual({
    schemaVersion: 1,
    applications: { app: "owner" },
    infrastructure: ["infra"],
  });
  for (const invalid of [
    { schemaVersion: 1, applications: { app: "" }, infrastructure: [] },
    {
      schemaVersion: 1,
      applications: { app: "owner" },
      infrastructure: ["app"],
    },
    { schemaVersion: 1, applications: {}, infrastructure: ["infra", "infra"] },
    { schemaVersion: 1, applications: {}, infrastructure: [], extra: true },
  ])
    expect(() => parseImageTargetsPolicy(invalid)).toThrow();
});

test("policy loads before workspace dependencies are installed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "image-policy-bootstrap-"));
  try {
    await mkdir(path.join(dir, "src/images"), { recursive: true });
    await copyFile(
      new URL("image-targets.ts", import.meta.url),
      path.join(dir, "src/images/image-targets.ts"),
    );
    await copyFile(
      new URL("../image-targets.json", import.meta.url),
      path.join(dir, "src/image-targets.json"),
    );
    await writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "@shepherdjerred/ops-model",
        type: "module",
        exports: { "./image-targets.json": "./src/image-targets.json" },
      }),
    );
    const result = Bun.spawnSync(
      [process.execPath, "--no-install", "src/images/image-targets.ts"],
      { cwd: dir, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
