import { lstat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isHadolintCandidate } from "../../tools/hadolint.ts";
import { isShellcheckNamed } from "../../tools/shell-files.ts";
import { runAllowExit } from "../run.ts";
import { gitText } from "./git.ts";

const linters = [
  { name: "shellcheck", selects: isShellcheckNamed, args: [] },
  {
    name: "hadolint",
    selects: isHadolintCandidate,
    args: ["--config", ".hadolint.yaml"],
  },
] as const;

export function fileLinter(task: string) {
  return linters.find(({ name }) => task.startsWith(name + ":"))?.name;
}

export function fileLintFix(task: string): string | undefined {
  const tool = fileLinter(task);
  return tool === undefined
    ? undefined
    : `bun run ${tool}, then fix the reported diagnostics`;
}

// Keep the original paths across main and all prefixes. An inherited error
// in one file must not excuse a new one in a second file.
export function fileLintTasks(files: readonly string[]): string[] {
  return linters.flatMap(({ name, selects }) =>
    files
      .filter((file) => selects(file))
      .map((file) => name + ":" + JSON.stringify(file)),
  );
}

const diagnostics = z.array(
  z.object({
    file: z.string(),
    code: z.union([
      z.number().int().positive(),
      z.string().regex(/^(?:DL|SC)\d+$/u),
    ]),
    line: z.number().int().positive(),
  }),
);

async function trackedInputs(
  tree: string,
  tasks: readonly string[],
  { name, selects }: (typeof linters)[number],
): Promise<string[]> {
  const prefix = name + ":";
  const requested = tasks
    .filter((task) => task.startsWith(prefix))
    .map((task) =>
      z
        .string()
        .min(1)
        .parse(JSON.parse(task.slice(prefix.length))),
    );
  if (requested.length === 0) return [];
  // A deleted file or one added later in the train may be absent.
  const listing = await gitText(tree, [
    "--literal-pathspecs",
    "ls-files",
    "-z",
    "--",
    ...requested,
  ]);
  const tracked = new Set(listing.split("\0"));
  const files = requested.filter((file) => tracked.has(file));
  for (const file of files) {
    const info = await lstat(path.join(tree, file));
    if (!selects(file) || !info.isFile())
      throw new Error(
        `Expected a regular ${name} input for ${JSON.stringify(file)}`,
      );
  }
  return files;
}

async function runLinter(
  tree: string,
  files: readonly string[],
  { name, args }: (typeof linters)[number],
) {
  const { exitCode, stdout } = await runAllowExit(
    [name, ...args, "--format=json", "--", ...files],
    { cwd: tree, capture: true, echoCapturedStdout: false },
  );
  if (exitCode !== 0 && exitCode !== 1)
    throw new Error(`${name} exited ${String(exitCode)}`);
  const findings = diagnostics.parse(JSON.parse(stdout));
  if (exitCode === 0) return [];
  if (findings.length === 0)
    throw new Error(`${name} failed without a diagnostic`);
  return findings;
}

/** One invocation per affected tool. Only confirmed diagnostics name a PR. */
export async function fileLintFailures(
  tree: string,
  tasks: readonly string[],
): Promise<Map<string, string>> {
  const failed = new Map<string, string>();
  for (const linter of linters) {
    const { name } = linter;
    const prefix = name + ":";
    const files = await trackedInputs(tree, tasks, linter);
    if (files.length === 0) continue;
    const findings = await runLinter(tree, files, linter);
    for (const { file, code, line } of findings) {
      if (
        !files.includes(file) ||
        (typeof code === "number") !== (name === "shellcheck")
      )
        throw new Error(`Unexpected ${name} diagnostic`);
      const task = prefix + JSON.stringify(file);
      const rule = typeof code === "number" ? "SC" + String(code) : code;
      const message = `${rule} in ${JSON.stringify(file)} at line ${String(line)}`;
      console.error(message);
      if (!failed.has(task)) failed.set(task, message);
    }
  }
  return failed;
}
