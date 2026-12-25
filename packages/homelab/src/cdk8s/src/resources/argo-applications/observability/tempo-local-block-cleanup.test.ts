import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { tempoLocalBlockCleanup } from "./tempo-local-block-cleanup.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

const blockName = (index: number) =>
  `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;

/** A volume with `blocks` old blocks and a WAL file that must survive. */
async function volume(blocks: number) {
  const created = await mkdtemp(path.join(tmpdir(), "tempo-cleanup-"));
  roots.push(created);
  const root = created.replaceAll("\\", "/");
  await Bun.write(`${root}/wal/keep`, "wal");
  const directory = `${root}/traces/single-tenant`;
  await mkdir(directory, { recursive: true });
  await Promise.all(
    Array.from({ length: blocks }, (_, index) =>
      mkdir(`${directory}/${blockName(index)}`),
    ),
  );
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  for (const name of [
    `${blockName(0)}/meta.json`,
    "index.json.gz",
    "index.pb.zst",
  ]) {
    await Bun.write(`${directory}/${name}`, "{}");
    await utimes(`${directory}/${name}`, old, old);
  }
  return { root, directory };
}

/** Run the script on `root`, after `prelude` has replaced any commands. */
function run(root: string, prelude = ""): string {
  const script = tempoLocalBlockCleanup.command[2] ?? "";
  const result = Bun.spawnSync(
    ["sh", "-c", `${prelude}\n${script.replaceAll("/var/tempo", root)}`],
    { windowsHide: true },
  );
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

it("names only the reviewed directory in its delete command", () => {
  const deletes = (tempoLocalBlockCleanup.command[2] ?? "")
    .split("\n")
    .filter((line) => line.includes("rm "));
  expect(deletes).toHaveLength(1);
  expect(deletes[0]).toMatch(
    /^rm -rf \/var\/tempo\/traces\/single-tenant \|\|/u,
  );
});

it("removes the reviewed blocks once and leaves the rest of the volume", async () => {
  const { root } = await volume(3);
  expect(run(root)).toContain("removed 3 blocks");
  expect(await readdir(`${root}/traces`)).toEqual([]);
  expect(await readdir(`${root}/wal`)).toEqual(["keep"]);
  expect(run(root)).toContain("nothing to remove");
});

// Creating 335 directories is slow on a busy Windows host.
it("refuses more blocks than were reviewed", async () => {
  const { root, directory } = await volume(335);
  expect(run(root)).toContain("REFUSED, found 335 blocks");
  expect(await readdir(directory)).toHaveLength(337);
}, 30_000);

it("refuses a directory that is still being written", async () => {
  const { root, directory } = await volume(2);
  await Bun.write(`${directory}/${blockName(1)}/data.parquet`, "new");
  expect(run(root)).toContain("REFUSED, a file changed");
  expect(await readdir(directory)).toHaveLength(4);
});

it("refuses an entry that is not a block or an index", async () => {
  const { root, directory } = await volume(1);
  await mkdir(`${directory}/notes`);
  expect(run(root)).toContain("REFUSED, unexpected entry: notes");
  expect(await readdir(directory)).toHaveLength(4);
});

it("refuses a directory without any block", async () => {
  const { root, directory } = await volume(1);
  await rm(`${directory}/${blockName(0)}`, { recursive: true });
  expect(run(root)).toContain("REFUSED, found 0 blocks");
  expect(await readdir(directory)).toHaveLength(2);
});

it.each(["readlink", "ls", "find"])(
  "refuses when %s fails, with or without output",
  async (command) => {
    const { root, directory } = await volume(2);
    for (const body of ["return 2", `command ${command} "$@"; return 1`])
      expect(run(root, `${command}() { ${body}; }`)).toContain("REFUSED");
    expect(await readdir(directory)).toHaveLength(4);
  },
);

it("reports a failed delete and still lets Tempo start", async () => {
  const { root, directory } = await volume(2);
  expect(run(root, "rm() { return 1; }")).toContain("FAILED, some files");
  expect(await readdir(directory)).toHaveLength(4);
});

it("refuses a link to another directory", async () => {
  const { root, directory } = await volume(1);
  await rm(directory, { recursive: true });
  await symlink(`${root}/wal`, directory, "dir");
  expect(run(root)).toContain("REFUSED, path resolves to");
  expect(await readdir(`${root}/wal`)).toEqual(["keep"]);
});
