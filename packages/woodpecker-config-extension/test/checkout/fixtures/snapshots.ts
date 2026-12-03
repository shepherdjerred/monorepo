import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
const { join } = path;

export const GIB = 1024 ** 3;
/** One monorepo snapshot on 2026-12-03: 1,247,308,780 declared bytes. */
export const SNAPSHOT = 1_247_308_780;
export const CLAIM = 20 * GIB;

const roots: string[] = [];

/** A private directory removed by `removeScratch`. */
export async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ci-source-admission-test-"));
  roots.push(root);
  return root;
}

export async function removeScratch(): Promise<void> {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
}

let sequence = 0;
/** A published snapshot declaring `bytes`, with no objects behind it. */
export async function published(parent: string, bytes: number) {
  sequence += 1;
  const commit = sequence.toString(16).padStart(40, "0");
  await mkdir(join(parent, commit), { recursive: true });
  await Bun.write(
    join(parent, commit, "manifest.json"),
    JSON.stringify({
      version: 1,
      repository: "https://github.com/shepherdjerred/monorepo.git",
      commit,
      tree: "f".repeat(40),
      objectBytes: bytes,
    }),
  );
}

export const commitId = (n: number) => n.toString(16).padStart(40, "a");
