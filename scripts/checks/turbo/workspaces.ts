import path from "node:path";

export type Workspace = { readonly name: string; readonly directory: string };

const workspaceDirectories = new WeakMap<
  readonly Workspace[],
  ReadonlyMap<string, string>
>();

/** Turbo's root package. It owns the files outside every workspace. */
export const ROOT_PACKAGE = "//";

/** Exception list shared by workspace selection and its submit gate. */
export const KNOWN_READS_FILE =
  "scripts/checks/turbo/known-undeclared-reads.json";

/** The workspace whose directory most deeply contains the file, or "//". */
export function ownerOf(
  workspaces: readonly Workspace[],
  file: string,
): string {
  let directories = workspaceDirectories.get(workspaces);
  if (directories === undefined) {
    directories = new Map(
      workspaces
        .filter((workspace) => workspace.directory !== "")
        .map((workspace) => [workspace.directory, workspace.name]),
    );
    workspaceDirectories.set(workspaces, directories);
  }
  for (
    let directory = path.posix.dirname(file);
    directory !== "." && directory !== "/";
    directory = path.posix.dirname(directory)
  ) {
    const owner = directories.get(directory);
    if (owner !== undefined) return owner;
  }
  return ROOT_PACKAGE;
}
