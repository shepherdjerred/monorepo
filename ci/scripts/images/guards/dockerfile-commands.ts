import nodePath from "node:path";

export type DockerfileStage = {
  readonly name: string;
  readonly base: string;
  readonly lines: readonly string[];
};

// The image recipes use && chains and (cd workspace && bun run build).
// A subshell's directory does not carry into the following command.
export function* runCommands(line: string, workdir: string) {
  let cwd = workdir;
  const parents: string[] = [];
  for (const part of line
    .slice(4)
    .trim()
    .split(/\s*&&\s*/u)) {
    const grouped = part.startsWith("(cd ");
    if (grouped) parents.push(cwd);
    const end = parents.length > 0 && part.endsWith(")");
    const command = part.slice(grouped ? 1 : 0, end ? -1 : undefined).trim();
    const cd = /^cd\s+(\S+)$/u.exec(command)?.[1];
    if (cd === undefined)
      yield { command, dir: nodePath.posix.relative("/app", cwd) };
    else cwd = nodePath.posix.resolve(cwd, cd);
    const parent = end ? parents.pop() : undefined;
    if (parent !== undefined) cwd = parent;
  }
}

/** WORKDIR persists across FROM descendants, while cd is local to a RUN. */
export function* stageCommands(stages: readonly DockerfileStage[]) {
  let workdir = "/app";
  for (const owner of stages) {
    for (const [index, line] of owner.lines.entries()) {
      const dest = /^WORKDIR\s+(\S+)$/iu.exec(line)?.[1];
      if (dest !== undefined) workdir = nodePath.posix.resolve(workdir, dest);
      if (!/^RUN\s/iu.test(line)) continue;
      for (const run of runCommands(line, workdir))
        yield { owner, index, ...run };
    }
  }
}
