import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { verifyImageNativeToolsInputs } from "./ensure-native-tools.ts";

const evidencePaths = [
  "packages/media/scripts/regex-oracle/RegexOracle.csproj",
  "packages/media/scripts/regex-oracle/Program.cs",
  "packages/media/scripts/regex-oracle/ProtocolValidator.cs",
  "packages/media/src/migration/regex-protocol.schema.json",
  "packages/media/scripts/subtitle-build-requirements.txt",
  "packages/media/scripts/subtitle-requirements.txt",
];

describe("image evidence for Media native test tools", () => {
  let tempDir: string;
  let checkoutRoot: string;
  let imageRoot: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "media-native-evidence-"));
    checkoutRoot = path.join(tempDir, "checkout");
    imageRoot = path.join(tempDir, "image");
    await Promise.all(
      [checkoutRoot, imageRoot].flatMap((root) => [
        Bun.write(
          path.join(root, ".mise.toml"),
          '[tools]\ndotnet = "10.0.404"\n',
        ),
        ...evidencePaths.map((file) =>
          Bun.write(path.join(root, file), `${file}\n`),
        ),
      ]),
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("accepts identical fixture inputs and an unchanged .NET pin", async () => {
    await Bun.write(
      path.join(checkoutRoot, ".mise.toml"),
      '[tools]\ndotnet = "10.0.404"\njava = "25"\n',
    );
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).resolves.toBeUndefined();
  });

  test.each(evidencePaths)("rejects a byte change in %s", async (file) => {
    await Bun.write(path.join(checkoutRoot, file), `${file}\r\n`);
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).rejects.toThrow(`Media native tool image input differs: ${file}`);
  });

  test("rejects a different .NET pin with identical fixture inputs", async () => {
    await Bun.write(
      path.join(checkoutRoot, ".mise.toml"),
      '[tools]\ndotnet = "10.0.405"\n',
    );
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).rejects.toThrow("Media native tool image .NET pin differs: .mise.toml");
  });

  test("requires immutable image evidence", async () => {
    const file = "packages/media/scripts/subtitle-requirements.txt";
    await rm(path.join(imageRoot, file));
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).rejects.toThrow(file);
  });
});
