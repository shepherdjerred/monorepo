import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";

const FRONTMATTER_OPEN = /^\u{FEFF}?(?:[ \t]*\r?\n)*---[ \t]*(?:\r?\n|$)/u;
const FRONTMATTER_CLOSE = /^---[ \t]*(?:\r?\n|$)/mu;
const HTML_COMMENT = /<!--[\s\S]*?-->/gu;
const SCRIPT_OPEN_TAG = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>/giu;
const SCRIPT_CLOSE_TAG = /<\/script\s*>/iu;
const SCRIPT_INLINE_ATTR = /\b(?:is:inline|define:vars|src\s*=)/iu;
const SCRIPT_TYPE_ATTR = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/iu;

/** Directories never walked when scanning or staging source roots. */
const SKIPPED_DIRS = new Set(["node_modules", ".venv"]);

/** Files whose contents dependency-cruiser parses, copied so realpaths stay inside the staging dir. */
const COPIED_FILE = /\.(?:[cm]?[jt]sx?|json)$/iu;

const RecordSchema = z.record(z.string(), z.unknown());

const PackageJsonSchema = z.looseObject({
  imports: RecordSchema.optional(),
});

const TsConfigSchema = z.looseObject({
  extends: z.union([z.string(), z.array(z.string())]).optional(),
  compilerOptions: z
    .looseObject({
      paths: z.record(z.string(), z.array(z.string())).optional(),
    })
    .optional(),
});

function isBundledScriptTag(attributes: string): boolean {
  if (SCRIPT_INLINE_ATTR.test(attributes)) return false;
  const typeMatch = SCRIPT_TYPE_ATTR.exec(attributes);
  if (typeMatch === null) return true;
  const scriptType = (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? "")
    .trim()
    .toLowerCase();
  return scriptType === "" || scriptType === "module";
}

function extractTemplateScripts(template: string): string[] {
  const withoutComments = template.replaceAll(HTML_COMMENT, "");
  const scripts: string[] = [];
  SCRIPT_OPEN_TAG.lastIndex = 0;

  let match = SCRIPT_OPEN_TAG.exec(withoutComments);
  while (match !== null) {
    const attributes = match[1] ?? "";
    const bodyStart = match.index + match[0].length;
    if (attributes.trimEnd().endsWith("/")) {
      match = SCRIPT_OPEN_TAG.exec(withoutComments);
      continue;
    }
    const rest = withoutComments.slice(bodyStart);
    const closeMatch = SCRIPT_CLOSE_TAG.exec(rest);
    if (closeMatch !== null) {
      const body = rest.slice(0, closeMatch.index).trim();
      if (body !== "" && isBundledScriptTag(attributes)) {
        scripts.push(body);
      }
      SCRIPT_OPEN_TAG.lastIndex =
        bodyStart + closeMatch.index + closeMatch[0].length;
    }
    match = SCRIPT_OPEN_TAG.exec(withoutComments);
  }
  return scripts;
}

/**
 * Extract the TypeScript/JavaScript code that participates in Astro's module
 * graph: the frontmatter fence (`--- ... ---`) and any bundled `<script>` tags
 * in the template body.
 *
 * Inline (`is:inline`, `define:vars`), external (`src=...`), and non-module
 * (`type="application/ld+json"`, etc.) script tags are ignored because Astro
 * does not bundle them into the module graph.
 */
export function extractAstroScript(source: string): string {
  const parts: string[] = [];
  let template = source;

  const openMatch = FRONTMATTER_OPEN.exec(source);
  if (openMatch !== null) {
    const afterOpen = source.slice(openMatch[0].length);
    const closeMatch = FRONTMATTER_CLOSE.exec(afterOpen);
    if (closeMatch !== null) {
      const frontmatter = afterOpen.slice(0, closeMatch.index).trim();
      if (frontmatter !== "") parts.push(frontmatter);
      template = afterOpen.slice(closeMatch.index + closeMatch[0].length);
    }
  }

  parts.push(...extractTemplateScripts(template));
  return parts.join("\n;\n");
}

async function hasAstroFilesInDir(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      if (await hasAstroFilesInDir(path.join(directory, entry.name))) {
        return true;
      }
    } else if (entry.name.endsWith(".astro")) {
      return true;
    }
  }
  return false;
}

async function hasAstroFiles(
  packageRoot: string,
  roots: readonly string[],
): Promise<boolean> {
  for (const root of roots) {
    if (await hasAstroFilesInDir(path.join(packageRoot, root))) return true;
  }
  return false;
}

function augmentImportTarget(target: unknown): unknown {
  if (typeof target === "string") {
    return target.endsWith("/*") ? `${target.slice(0, -1)}*.astro.ts` : target;
  }
  const parsed = RecordSchema.safeParse(target);
  if (parsed.success) {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed.data)) {
      result[key] = augmentImportTarget(value);
    }
    return result;
  }
  return target;
}

function augmentPackageImports(
  imports: Record<string, unknown>,
): Record<string, unknown> {
  const augmented: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(imports)) {
    if (key.endsWith("/*")) {
      augmented[`${key.slice(0, -1)}*.astro`] = augmentImportTarget(value);
    }
    augmented[key] = value;
  }
  return augmented;
}

async function stagePackageJson(
  packageRoot: string,
  stageRoot: string,
): Promise<void> {
  const sourcePath = path.join(packageRoot, "package.json");
  let raw: string;
  try {
    raw = await readFile(sourcePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  const parsed = PackageJsonSchema.safeParse(JSON.parse(raw));
  if (parsed.success && parsed.data.imports !== undefined) {
    const updated = {
      ...parsed.data,
      imports: augmentPackageImports(parsed.data.imports),
    };
    await writeFile(
      path.join(stageRoot, "package.json"),
      JSON.stringify(updated, null, 2),
      "utf8",
    );
    return;
  }
  await writeFile(path.join(stageRoot, "package.json"), raw, "utf8");
}

function resolveExtendsValue(
  value: string | string[],
  tsConfigDir: string,
): string | string[] {
  if (typeof value === "string") {
    return value.startsWith(".") ? path.resolve(tsConfigDir, value) : value;
  }
  return value.map((item) =>
    item.startsWith(".") ? path.resolve(tsConfigDir, item) : item,
  );
}

function augmentTsPaths(
  paths: Record<string, string[]>,
): Record<string, string[]> {
  const augmented: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(paths)) {
    if (key.endsWith("/*")) {
      augmented[`${key.slice(0, -1)}*.astro`] = value.map((entry) =>
        entry.endsWith("/*") ? `${entry.slice(0, -1)}*.astro.ts` : entry,
      );
    }
    augmented[key] = value;
  }
  return augmented;
}

const JSONC_COMMENT_OR_STRING =
  /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu;
const JSONC_TRAILING_COMMA_OR_STRING = /"(?:\\.|[^"\\])*"|,(\s*[}\]])/gu;

function parseJsonc(raw: string): unknown {
  const withoutComments = raw.replaceAll(JSONC_COMMENT_OR_STRING, (match) =>
    match.startsWith('"') ? match : "",
  );
  const normalized = withoutComments.replaceAll(
    JSONC_TRAILING_COMMA_OR_STRING,
    (match, closing: string | undefined) =>
      match.startsWith('"') ? match : (closing ?? ""),
  );
  return JSON.parse(normalized);
}

async function stageTsConfig(
  packageRoot: string,
  stageRoot: string,
  tsConfigFileName: string,
): Promise<void> {
  const sourcePath = path.join(packageRoot, tsConfigFileName);
  const destPath = path.join(stageRoot, tsConfigFileName);
  let raw: string;
  try {
    raw = await readFile(sourcePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  await mkdir(path.dirname(destPath), { recursive: true });
  let json: unknown;
  try {
    json = parseJsonc(raw);
  } catch {
    await writeFile(destPath, raw, "utf8");
    return;
  }
  const parsed = TsConfigSchema.safeParse(json);
  if (!parsed.success) {
    await writeFile(destPath, raw, "utf8");
    return;
  }
  const tsConfigDir = path.dirname(sourcePath);
  const updated = {
    ...parsed.data,
    ...(parsed.data.extends === undefined
      ? {}
      : { extends: resolveExtendsValue(parsed.data.extends, tsConfigDir) }),
    ...(parsed.data.compilerOptions?.paths === undefined
      ? {}
      : {
          compilerOptions: {
            ...parsed.data.compilerOptions,
            paths: augmentTsPaths(parsed.data.compilerOptions.paths),
          },
        }),
  };
  await writeFile(destPath, JSON.stringify(updated, null, 2), "utf8");
}

async function stageNodeModules(
  packageRoot: string,
  stageRoot: string,
): Promise<void> {
  const sourceNodeModules = path.join(packageRoot, "node_modules");
  try {
    await stat(sourceNodeModules);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  await symlink(sourceNodeModules, path.join(stageRoot, "node_modules"));
}

async function stageDirectory(options: {
  packageRoot: string;
  stageRoot: string;
  relativeDir: string;
  astroMap: Map<string, string>;
}): Promise<void> {
  const { packageRoot, stageRoot, relativeDir, astroMap } = options;
  const sourceDir = path.join(packageRoot, relativeDir);
  const destDir = path.join(stageRoot, relativeDir);
  await mkdir(destDir, { recursive: true });

  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const relPath = path.posix.join(relativeDir, entry.name);
    const srcAbs = path.join(sourceDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      await stageDirectory({
        packageRoot,
        stageRoot,
        relativeDir: relPath,
        astroMap,
      });
    } else if (entry.name.endsWith(".astro")) {
      const source = await readFile(srcAbs, "utf8");
      const syntheticRel = `${relPath}.ts`;
      await writeFile(
        path.join(stageRoot, syntheticRel),
        extractAstroScript(source),
        "utf8",
      );
      astroMap.set(syntheticRel, relPath);
    } else if (COPIED_FILE.test(entry.name)) {
      await copyFile(srcAbs, path.join(destDir, entry.name));
    } else {
      await symlink(srcAbs, path.join(destDir, entry.name));
    }
  }
}

export type CruiseWorkspace = {
  /** Base directory to pass to dependency-cruiser (`packageRoot` when no `.astro` files exist). */
  baseDir: string;
  /** True when `.astro` files were staged into a temporary workspace. */
  staged: boolean;
  /** Map any synthetic `.astro.ts` path back to its real `.astro` path. */
  restorePath: (modulePath: string) => string;
};

/**
 * Run a dependency-cruiser operation with `.astro` file support.
 *
 * When the roots contain no `.astro` files, runs directly against `packageRoot`
 * with zero overhead. When `.astro` files are present, stages the roots into a
 * temporary directory where each `foo.astro` is written as `foo.astro.ts`
 * containing its extracted frontmatter and bundled `<script>` blocks, then maps
 * synthetic paths back to `.astro` after the cruise.
 */
export async function withAstroWorkspace<T>(
  options: {
    packageRoot: string;
    roots: readonly string[];
    tsConfigFileName: string;
  },
  run: (workspace: CruiseWorkspace) => Promise<T>,
): Promise<T> {
  const { packageRoot, roots, tsConfigFileName } = options;
  if (!(await hasAstroFiles(packageRoot, roots))) {
    return run({
      baseDir: packageRoot,
      staged: false,
      restorePath: (modulePath) => modulePath,
    });
  }

  const stageRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "architecture-astro-")),
  );
  const astroMap = new Map<string, string>();
  try {
    await stageNodeModules(packageRoot, stageRoot);
    await stagePackageJson(packageRoot, stageRoot);
    await stageTsConfig(packageRoot, stageRoot, tsConfigFileName);
    for (const root of roots) {
      await stageDirectory({
        packageRoot,
        stageRoot,
        relativeDir: root,
        astroMap,
      });
    }
    return await run({
      baseDir: stageRoot,
      staged: true,
      restorePath: (modulePath) => astroMap.get(modulePath) ?? modulePath,
    });
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}
