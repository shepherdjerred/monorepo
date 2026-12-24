import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { PaletteSchema, TokensSchema } from "./design-tokens-spec.ts";
import { writeFileIfChanged } from "./generate-csharp.ts";
import { renderCSharpDesignTokens } from "./render-csharp-tokens.ts";
import { renderSwiftDesignTokens } from "./render-swift-tokens.ts";
import { renderWebTokensCss } from "./render-web-tokens.ts";

export async function runTool(
  cmd: readonly string[],
  cwd?: string,
): Promise<void> {
  const proc = Bun.spawn([...cmd], {
    ...(cwd === undefined ? {} : { cwd }),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `Command failed (exit ${String(exitCode)}): ${cmd.join(" ")}\n${stderr || stdout}`,
    );
  }
}

export async function generateDesignTokens(
  protocolDir: string,
  root: string,
): Promise<{
  readonly webCssPath: string;
  readonly swiftTokensPath: string;
  readonly csharpTokensPath: string;
}> {
  const presentationDir = path.join(protocolDir, "presentation");
  const [palette, tokens] = await Promise.all([
    Bun.file(path.join(presentationDir, "palette.json"))
      .json()
      .then((json: unknown) => PaletteSchema.parse(json)),
    Bun.file(path.join(presentationDir, "tokens.json"))
      .json()
      .then((json: unknown) => TokensSchema.parse(json)),
  ]);

  const webCssPath = path.join(
    root,
    "packages/tasknotes-web/src/ui/generated-tokens.css",
  );
  const macosRoot = path.join(root, "packages/tasknotes-macos");
  const swiftTokensPath = path.join(
    macosRoot,
    "Sources/TaskNotesKit/Generated/FacetDesignTokens.swift",
  );
  const windowsRoot = path.join(root, "packages/tasknotes-windows");
  const csharpTokensPath = path.join(
    windowsRoot,
    "src/TaskNotes.Windows.Host/Generated/FacetDesignTokens.cs",
  );

  await Promise.all([
    mkdir(path.dirname(webCssPath), { recursive: true }),
    mkdir(path.dirname(swiftTokensPath), { recursive: true }),
    mkdir(path.dirname(csharpTokensPath), { recursive: true }),
  ]);

  const rawCss = renderWebTokensCss(palette, tokens);
  const rawSwift = renderSwiftDesignTokens(palette);
  const rawCSharp = renderCSharpDesignTokens(palette);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "facet-tokens-"));
  try {
    const tempCssPath = path.join(tempDir, "generated-tokens.css");
    const tempSwiftPath = path.join(tempDir, "FacetDesignTokens.swift");
    await Promise.all([
      Bun.write(tempCssPath, rawCss),
      Bun.write(tempSwiftPath, rawSwift),
    ]);

    await runTool(
      ["bunx", "--no-install", "oxfmt", "--write", tempCssPath],
      root,
    );

    const xcrunBin = Bun.which("xcrun");
    if (xcrunBin !== null) {
      const swiftFormatConfig = path.join(macosRoot, ".swift-format");
      await runTool([
        xcrunBin,
        "swift-format",
        "format",
        "--in-place",
        "--configuration",
        swiftFormatConfig,
        tempSwiftPath,
      ]);
    }

    const [finalCss, finalSwift] = await Promise.all([
      Bun.file(tempCssPath).text(),
      Bun.file(tempSwiftPath).text(),
    ]);

    await Promise.all([
      writeFileIfChanged(webCssPath, finalCss),
      writeFileIfChanged(swiftTokensPath, finalSwift),
      writeFileIfChanged(csharpTokensPath, rawCSharp),
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  return { webCssPath, swiftTokensPath, csharpTokensPath };
}
