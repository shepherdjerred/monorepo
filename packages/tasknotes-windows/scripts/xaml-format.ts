import path from "node:path";

const packageRoot = path.resolve(import.meta.dir, "..");
const sourceRootFlag = "--source-root";
let passive = false;
const overrideRoots: string[] = [];
const unknown: string[] = [];
const rawArguments = Bun.argv.slice(2);
for (let index = 0; index < rawArguments.length; index += 1) {
  const argument = rawArguments[index];
  if (argument === "--check") {
    passive = true;
  } else if (argument === sourceRootFlag) {
    index += 1;
    const value = rawArguments[index];
    if (value === undefined) {
      throw new Error(`${sourceRootFlag} requires a directory.`);
    }
    overrideRoots.push(value);
  } else if (argument !== undefined) {
    unknown.push(argument);
  }
}
if (unknown.length > 0) {
  throw new Error(`Unknown XAML formatting arguments: ${unknown.join(", ")}`);
}

// --source-root replaces the handwritten roots so the gate test can point the
// real script at a fixture directory instead of seeding the package sources.
const sourceRoots =
  overrideRoots.length > 0
    ? overrideRoots
    : ["src/TaskNotes.Windows.App", "tests/TaskNotes.Windows.App.Tests"];
const files: string[] = [];
for (const sourceRoot of sourceRoots) {
  const glob = new Bun.Glob("**/*.xaml");
  for await (const file of glob.scan({
    cwd: path.resolve(packageRoot, sourceRoot),
    onlyFiles: true,
  })) {
    const normalized = file.split(path.sep).join("/");
    if (
      normalized.startsWith("bin/") ||
      normalized.includes("/bin/") ||
      normalized.startsWith("obj/") ||
      normalized.includes("/obj/")
    ) {
      continue;
    }
    files.push(path.join(sourceRoot, normalized));
  }
}

files.sort((left, right) => left.localeCompare(right));
if (files.length === 0) {
  throw new Error("No handwritten TaskNotes Windows XAML files were found.");
}

const child = Bun.spawn(
  [
    process.execPath,
    "scripts/dotnet.ts",
    "xstyler",
    "--file",
    files.join(","),
    ...(passive ? ["--passive"] : []),
    "--loglevel",
    "Minimal",
  ],
  {
    cwd: packageRoot,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  },
);
process.exit(await child.exited);
