/**
 * Every file the protocol generator writes, rendered in memory. `generate.ts`
 * writes the result and the tests compare it with the committed files, so both
 * see the same bytes.
 */
import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { renderCSharpProtocol } from "./generate-csharp.ts";
import { renderDesignTokens, runTool } from "./generate-tokens.ts";
import { postProcessSwift } from "./post-process-swift.ts";
import type { ProtocolSpec } from "./protocol-spec.ts";
import { layoutSwift } from "./swift-layout.ts";

const protocolDir = import.meta.dir;
const root = path.resolve(protocolDir, "../..");

export const PROTOCOL_PATHS = {
  tsIndexPath: path.join(protocolDir, "generated/index.ts"),
  tsServerPath: path.join(
    root,
    "packages/tasknotes-server/src/protocol/generated.ts",
  ),
  swiftPath: path.join(
    root,
    "packages/tasknotes-macos/Sources/TaskNotesKit/Generated/Protocol.swift",
  ),
  csharpPath: path.join(protocolDir, "generated/FacetProtocol.cs"),
} as const;

export type GeneratedFile = {
  readonly path: string;
  readonly content: string;
};

async function renderTypeshare(
  typeshareBin: string,
  spec: ProtocolSpec,
): Promise<readonly GeneratedFile[]> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "facet-protocol-"));
  try {
    const tempTsPath = path.join(tempDir, "index.ts");
    const tempSwiftPath = path.join(tempDir, "Protocol.swift");

    await $`${typeshareBin} ${protocolDir} --lang=typescript --output-file=${tempTsPath}`.quiet();
    await $`${typeshareBin} ${protocolDir} --lang=swift --output-file=${tempSwiftPath}`.quiet();

    await runTool(
      ["bunx", "--no-install", "oxfmt", "--write", tempTsPath],
      root,
    );
    const tsContent = await Bun.file(tempTsPath).text();
    const rawSwift = await Bun.file(tempSwiftPath).text();

    return [
      { path: PROTOCOL_PATHS.tsIndexPath, content: tsContent },
      { path: PROTOCOL_PATHS.tsServerPath, content: tsContent },
      {
        path: PROTOCOL_PATHS.swiftPath,
        content: layoutSwift(postProcessSwift(rawSwift, spec)),
      },
    ];
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/** Without `typeshare` the TypeScript and Swift protocol files are not rendered. */
export async function renderGeneratedFiles(
  typeshareBin: string | null,
): Promise<{
  readonly files: readonly GeneratedFile[];
  readonly spec: ProtocolSpec;
}> {
  const csharp = await renderCSharpProtocol(protocolDir);
  const files: GeneratedFile[] = [
    { path: PROTOCOL_PATHS.csharpPath, content: csharp.content },
    ...(await renderDesignTokens(protocolDir, root)),
  ];
  if (typeshareBin !== null) {
    files.push(...(await renderTypeshare(typeshareBin, csharp.spec)));
  }
  return { files, spec: csharp.spec };
}

/** Paths whose file on disk is not byte-for-byte what was rendered. */
export async function findDriftedFiles(
  files: readonly GeneratedFile[],
): Promise<string[]> {
  const drifted: string[] = [];
  for (const file of files) {
    if ((await Bun.file(file.path).text()) !== file.content) {
      drifted.push(path.relative(root, file.path));
    }
  }
  return drifted;
}
