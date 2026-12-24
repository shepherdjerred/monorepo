import path from "node:path";
import { scanFiles } from "./helpers.ts";
import {
  reachableTracingUse,
  tracingUse,
  type Source,
} from "./trace-source.ts";

/** The last script or binary a Dockerfile's final `CMD` names. */
function defaultCommand(dockerfile: string): string | undefined {
  const command = [...dockerfile.matchAll(/^CMD (.*)$/gmu)].at(-1)?.[1] ?? "";
  const script = [...command.matchAll(/[^\s"]+\.(?:ts|js)\b/gu)].at(-1)?.[0];
  // A bundle is built from the source of the same name.
  if (script !== undefined)
    return script.replace(/^dist\//u, "src/").replace(/\.js$/u, ".ts");
  return /"([^"]+)"\]$/u.exec(command)?.[1];
}

async function nearestDockerfile(root: string, source: string) {
  for (
    let directory = path.posix.dirname(source);
    directory !== ".";
    directory = path.posix.dirname(directory)
  ) {
    const file = Bun.file(path.join(root, directory, "Dockerfile"));
    if (await file.exists()) return { directory, text: await file.text() };
  }
  return;
}

/** Whether the image, or the script the container names, runs `source`. */
async function runsSource(root: string, entry: string, source: string) {
  const [, script] = entry.split(" ", 2);
  if (script !== undefined) return `/${source}`.endsWith(`/${script}`);
  const dockerfile = await nearestDockerfile(root, source);
  if (dockerfile === undefined) return false;
  const command = defaultCommand(dockerfile.text);
  if (command === undefined) return false;
  return source.endsWith(".rs")
    ? path.posix.basename(command) === path.posix.basename(dockerfile.directory)
    : `/${source}`.endsWith(`/${command}`);
}

export type EntryPointReport = {
  /** Entries whose container does not run the file they name. */
  readonly misnamed: readonly string[];
  /** Files that never start tracing, or that turn it off. */
  readonly untraced: readonly string[];
};

/**
 * Checks each traced container's entry point (`TRACE_ENTRY_POINTS`) against
 * the code. It proves that the entry point loads code that starts tracing, not
 * that the call runs: a runtime flag or a process role can still skip it.
 */
export async function checkTraceEntryPoints(
  root: string,
  entryPoints: ReadonlyMap<string, string>,
): Promise<EntryPointReport> {
  const misnamed: string[] = [];
  const untraced = new Set<string>();
  const sources = new Map<string, Source>();
  for (const [entry, source] of entryPoints) {
    if (!(await Bun.file(path.join(root, source)).exists())) {
      misnamed.push(`${entry} names ${source}, which does not exist`);
      continue;
    }
    if (!(await runsSource(root, entry, source)))
      misnamed.push(`${entry} does not run ${source}`);
    const { starts, off } = source.endsWith(".rs")
      ? await tracingUse(
          root,
          await scanFiles(root, `${path.posix.dirname(source)}/**/*.rs`),
        )
      : await reachableTracingUse(root, source, sources);
    if (!starts || off) untraced.add(source);
  }
  return { misnamed, untraced: [...untraced] };
}
