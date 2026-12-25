import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export async function writeSource(
  packageRoot: string,
  relativePath: string,
  contents: string,
): Promise<void> {
  const absolute = path.join(packageRoot, relativePath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, contents, "utf8");
}

/** A throwaway package with one module in `domain` and one in `server`. */
export async function createTempPackage(): Promise<string> {
  // realpath matters: on macOS the temp directory is reached through a
  // symlink, and dependency-cruiser reports realpaths — a symlinked baseDir
  // makes every module path absolute and silently unmatched by any rule.
  const packageRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "architecture-test-")),
  );
  const compilerOptions = {
    module: "esnext",
    moduleResolution: "bundler",
    target: "esnext",
    allowImportingTsExtensions: true,
    noEmit: true,
  };
  await writeSource(
    packageRoot,
    "tsconfig.json",
    JSON.stringify({ compilerOptions }),
  );
  await writeSource(
    packageRoot,
    "src/domain/rules.ts",
    "export const rule = 1;\n",
  );
  await writeSource(
    packageRoot,
    "src/server/http.ts",
    "export const serve = 1;\n",
  );
  return packageRoot;
}
