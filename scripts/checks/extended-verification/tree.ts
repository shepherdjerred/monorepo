/** Reads a git tree's entries and blobs without touching the working tree. */

import { run } from "../../lib/run.ts";

/** `<mode> <object id>` by repository path, for files and directories. */
export type TreeEntries = ReadonlyMap<string, string>;

export async function readTree(
  repoRoot: string,
  treeish: string,
): Promise<TreeEntries> {
  const result = await run(
    ["git", "ls-tree", "-r", "-t", "-z", "--full-tree", treeish],
    { cwd: repoRoot, capture: true, echoCapturedStdout: false },
  );
  return new Map(
    result.stdout
      .split("\0")
      .filter((record) => record !== "")
      .map((record) => {
        const separator = record.indexOf("\t");
        const [mode = "", , objectId = ""] = record
          .slice(0, separator)
          .split(" ");
        return [record.slice(separator + 1), `${mode} ${objectId}`] as const;
      }),
  );
}

/** The text of each path in `treeish`; a path that is not there is left out. */
export async function readBlobs(
  repoRoot: string,
  treeish: string,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const child = Bun.spawn(["git", "cat-file", "--batch"], {
    cwd: repoRoot,
    stdin: new Blob(paths.map((file) => `${treeish}:${file}\n`)),
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const [exitCode, output] = await Promise.all([
    child.exited,
    new Response(child.stdout).bytes(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`git cat-file --batch failed (exit ${String(exitCode)})`);
  }
  const decoder = new TextDecoder();
  const texts = new Map<string, string>();
  let offset = 0;
  for (const file of paths) {
    const headerEnd = output.indexOf(0x0a, offset);
    const header = decoder.decode(output.subarray(offset, headerEnd));
    offset = headerEnd + 1;
    const size = /^[0-9a-f]+ blob (\d+)$/u.exec(header)?.[1];
    if (size === undefined) continue;
    const end = offset + Number(size);
    texts.set(file, decoder.decode(output.subarray(offset, end)));
    offset = end + 1;
  }
  return texts;
}
