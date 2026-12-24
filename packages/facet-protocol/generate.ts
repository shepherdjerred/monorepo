import { $ } from "bun";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { generateCSharp, writeFileIfChanged } from "./generate-csharp.ts";
import {
  generateDesignTokens,
  runTool as runCommand,
} from "./generate-tokens.ts";
import { postProcessSwift } from "./post-process-swift.ts";
import { parseFacetProtocol } from "./protocol-spec.ts";
import { verifyGeneratedParity } from "./verify-parity.ts";

function verifyParserFailLoudlyInvariants(): void {
  let threwBadType = false;
  try {
    parseFacetProtocol(`
      #[typeshare]
      pub struct Bad {
          pub count: u64,
      }
    `);
  } catch {
    threwBadType = true;
  }
  if (!threwBadType) {
    throw new Error(
      "Parser invariant failure: expected unrecognized Rust field type 'u64' to throw.",
    );
  }

  let threwBadSerde = false;
  try {
    parseFacetProtocol(`
      #[typeshare]
      #[serde(rename_all = "camelCase")]
      pub struct BadSerde {
          pub id: String,
      }
    `);
  } catch {
    threwBadSerde = true;
  }
  if (!threwBadSerde) {
    throw new Error(
      "Parser invariant failure: expected unhandled #[serde(...)] attribute to throw.",
    );
  }
}

const protocolDir = import.meta.dir;
const root = path.resolve(protocolDir, "../..");

const generatedDir = path.join(protocolDir, "generated");
const serverDir = path.join(root, "packages/tasknotes-server/src/protocol");
const macosRoot = path.join(root, "packages/tasknotes-macos");
const appleDir = path.join(macosRoot, "Sources/TaskNotesKit/Generated");

const tsIndexPath = path.join(generatedDir, "index.ts");
const tsServerPath = path.join(serverDir, "generated.ts");
const swiftPath = path.join(appleDir, "Protocol.swift");

await mkdir(generatedDir, { recursive: true });

verifyParserFailLoudlyInvariants();
const { outputPath: csharpPath, spec } = await generateCSharp(protocolDir);
await generateDesignTokens(protocolDir, root);

const typeshareBin = Bun.which("typeshare");
if (typeshareBin === null) {
  process.stdout.write(
    "typeshare CLI not found in PATH; verifying pre-generated protocol files.\n",
  );
  await verifyGeneratedParity(spec, {
    tsIndexPath,
    tsServerPath,
    swiftPath,
    csharpPath,
  });
  process.stdout.write("Facet protocol parity check passed.\n");
  process.exit(0);
}

await Promise.all([
  mkdir(serverDir, { recursive: true }),
  mkdir(appleDir, { recursive: true }),
]);

const tempDir = await mkdtemp(path.join(os.tmpdir(), "facet-protocol-"));
try {
  const tempTsPath = path.join(tempDir, "index.ts");
  const tempSwiftPath = path.join(tempDir, "Protocol.swift");

  await $`typeshare ${protocolDir} --lang=typescript --output-file=${tempTsPath}`.quiet();
  await $`typeshare ${protocolDir} --lang=swift --output-file=${tempSwiftPath}`.quiet();

  await runCommand(
    ["bunx", "--no-install", "oxfmt", "--write", tempTsPath],
    root,
  );
  const tsContent = await Bun.file(tempTsPath).text();
  const rawSwift = await Bun.file(tempSwiftPath).text();
  const processedSwift = postProcessSwift(rawSwift, spec);
  await Bun.write(tempSwiftPath, processedSwift);

  const xcrunBin = Bun.which("xcrun");
  if (xcrunBin !== null) {
    const swiftFormatConfig = path.join(macosRoot, ".swift-format");
    await runCommand([
      xcrunBin,
      "swift-format",
      "format",
      "--in-place",
      "--configuration",
      swiftFormatConfig,
      tempSwiftPath,
    ]);
  }

  const finalSwift = await Bun.file(tempSwiftPath).text();

  await Promise.all([
    writeFileIfChanged(tsIndexPath, tsContent),
    writeFileIfChanged(tsServerPath, tsContent),
    writeFileIfChanged(swiftPath, finalSwift),
  ]);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

await verifyGeneratedParity(spec, {
  tsIndexPath,
  tsServerPath,
  swiftPath,
  csharpPath,
});

process.stdout.write(
  "Facet protocol code generation completed successfully.\n",
);
