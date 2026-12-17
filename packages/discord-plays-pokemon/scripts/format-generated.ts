import path from "node:path";

// Formats generated files with oxfmt via `--stdin-filepath` using a
// non-ignored synthetic filename of the same extension so `.oxfmtrc.json`
// rules apply without `ignorePatterns` skipping generated directories or
// causing oxfmt to exit 1 with "Expected at least one target file".
export async function formatGeneratedFiles(
  paths: readonly string[],
): Promise<void> {
  for (const filePath of paths) {
    const input = await Bun.file(filePath).text();
    const ext = path.extname(filePath);
    const virtualFilename = `format-target${ext.length > 0 ? ext : ".ts"}`;
    const proc = Bun.spawn(
      ["bunx", "oxfmt", "--stdin-filepath", virtualFilename],
      {
        stdin: new Blob([input]),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [formatted, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(
        `oxfmt exited with code ${String(exitCode)} for ${filePath}: ${stderr.trim()}`,
      );
    }
    if (formatted !== input) {
      await Bun.write(filePath, formatted);
    }
  }
}
