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

function xamlStyler(
  inputFiles: readonly string[],
  ...options: string[]
): string[] {
  return [
    process.execPath,
    "scripts/dotnet.ts",
    "xstyler",
    "--file",
    inputFiles.join(","),
    ...options,
  ];
}

async function formatWindowsFiles(): Promise<number> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let passed = 0;
  for (const file of files) {
    const source = Bun.file(path.resolve(packageRoot, file));
    const child = Bun.spawn(
      xamlStyler([file], "--write-to-stdout", "--loglevel", "None"),
      {
        cwd: packageRoot,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "inherit",
        windowsHide: true,
      },
    );
    const [original, output, exitCode] = await Promise.all([
      source.arrayBuffer(),
      new Response(child.stdout).arrayBuffer(),
      child.exited,
    ]);
    if (exitCode !== 0 || output.byteLength === 0) {
      throw new Error(
        `XAML Styler produced no valid output for ${file} (exit ${String(exitCode)}).`,
      );
    }
    // XAML Styler emits CRLF and can add a UTF-8 BOM when writing to stdout.
    const originalText = decoder.decode(original);
    const withoutBom = decoder
      .decode(output)
      .replace(/^\u{FEFF}/u, "")
      .replaceAll("\r\n", "\n");
    const formatted = originalText.startsWith("\u{FEFF}")
      ? `\u{FEFF}${withoutBom}`
      : withoutBom;
    if (formatted !== originalText) {
      if (passive) {
        console.error(file);
        continue;
      }
      await Bun.write(source, formatted);
    }
    passed += 1;
  }
  process.stdout.write(
    passive
      ? `${String(passed)} of ${String(files.length)} files pass format check.\n`
      : `Processed ${String(passed)} of ${String(files.length)} files.\n`,
  );
  return passed === files.length ? 0 : 1;
}

if (process.platform === "win32") {
  process.exit(await formatWindowsFiles());
}

const child = Bun.spawn(
  xamlStyler(files, ...(passive ? ["--passive"] : []), "--loglevel", "Minimal"),
  {
    cwd: packageRoot,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  },
);
process.exit(await child.exited);
