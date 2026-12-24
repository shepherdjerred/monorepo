import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { PaletteSchema, TokensSchema } from "./design-tokens-spec.ts";
import { renderCSharpDesignTokens } from "./render-csharp-tokens.ts";
import { renderSwiftDesignTokens } from "./render-swift-tokens.ts";
import { renderWebTokensCss } from "./render-web-tokens.ts";
import { layoutSwift } from "./swift-layout.ts";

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

async function formatCss(rawCss: string, root: string): Promise<string> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "facet-tokens-"));
  try {
    const tempCssPath = path.join(tempDir, "generated-tokens.css");
    await Bun.write(tempCssPath, rawCss);
    await runTool(
      ["bunx", "--no-install", "oxfmt", "--write", tempCssPath],
      root,
    );
    return await Bun.file(tempCssPath).text();
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function renderDesignTokens(
  protocolDir: string,
  root: string,
): Promise<readonly { readonly path: string; readonly content: string }[]> {
  const presentationDir = path.join(protocolDir, "presentation");
  const [palette, tokens] = await Promise.all([
    Bun.file(path.join(presentationDir, "palette.json"))
      .json()
      .then((json: unknown) => PaletteSchema.parse(json)),
    Bun.file(path.join(presentationDir, "tokens.json"))
      .json()
      .then((json: unknown) => TokensSchema.parse(json)),
  ]);

  return [
    {
      path: path.join(
        root,
        "packages/tasknotes-web/src/ui/generated-tokens.css",
      ),
      content: await formatCss(renderWebTokensCss(palette, tokens), root),
    },
    {
      path: path.join(
        root,
        "packages/tasknotes-macos/Sources/TaskNotesKit/Generated/FacetDesignTokens.swift",
      ),
      content: layoutSwift(renderSwiftDesignTokens(palette)),
    },
    {
      path: path.join(
        root,
        "packages/tasknotes-windows/src/TaskNotes.Windows.Host/Generated/FacetDesignTokens.cs",
      ),
      content: renderCSharpDesignTokens(palette),
    },
  ];
}
