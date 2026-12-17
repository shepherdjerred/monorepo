/** Format generated JSON through stdin: the real output path is formatter-ignored. */
export async function formatChampionMeta(json: string): Promise<string> {
  const formatter = Bun.spawn(
    [
      "bunx",
      "--no-install",
      "oxfmt",
      "--stdin-filepath",
      "champion-meta-snapshot.json",
    ],
    {
      cwd: `${import.meta.dir}/..`,
      stdin: Buffer.from(json),
      stdout: "pipe",
      stderr: "inherit",
      windowsHide: true,
    },
  );
  const formatted = await new Response(formatter.stdout).text();
  if ((await formatter.exited) !== 0) {
    throw new Error("oxfmt failed to format champion meta snapshot");
  }
  return formatted;
}
