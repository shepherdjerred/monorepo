import path from "node:path";
import { expect, it } from "vitest";

const packageRoot = path.resolve(import.meta.dirname, "..");
const read = async (file: string) =>
  Bun.file(path.join(packageRoot, file)).text();

it("gives PHPStan every XenForo stub file", async () => {
  const config = await read("phpstan.neon");
  const stubs = [...new Bun.Glob("stubs/**/*.php").scanSync(packageRoot)].map(
    (file) => file.replaceAll("\\", "/"),
  );
  expect(stubs.length).toBeGreaterThan(0);
  expect(stubs.filter((file) => !config.includes(`- ${file}\n`))).toEqual([]);
});

it("keeps PHPStan's files and the XenForo stubs out of the image", async () => {
  const dockerfile = await read("Dockerfile");
  const copy = dockerfile
    .replaceAll("\\\n", " ")
    .split("\n")
    .find((line) => line.endsWith(" packages/storm-forum /opt/storm-forum"));
  const excluded = [...(copy ?? "").matchAll(/--exclude=(\S+)/gu)].map(
    (match) => match[1],
  );
  expect(excluded).toEqual(
    expect.arrayContaining(["phpstan.neon", "phpstan-baseline.neon", "stubs"]),
  );
});
