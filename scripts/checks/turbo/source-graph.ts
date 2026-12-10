/**
 * The repository's source graph for `check-unhashed-reads`: which files a
 * module can read, through module specifiers (type-only ones included,
 * because `typecheck` and `lint` see types) and, at run time, through paths it
 * opens. Paths count when built from the module's own location or when the
 * source names one of `MENTIONED_FILES`, data that tests and scripts read with
 * `fs` or `git` rather than import.
 */

import path from "node:path";
import ts from "typescript";

export const CATALOG = "packages/version-catalog/src/catalog.json";
export const FLAG_USAGE = "packages/flags/src/flag-usage.generated.json";

/**
 * A data file read by path. `names` matches source text that names the file
 * or a directory holding it; a match makes that source a reader at run time.
 */
export type MentionedFile = {
  readonly file: string;
  readonly names: (text: string) => boolean;
};

const MENTIONED_FILES: readonly MentionedFile[] = [
  {
    file: CATALOG,
    names: (text) =>
      /version-catalog\/(?:src\/)?catalog\.json/u.test(text) ||
      /["'`](?:packages\/|(?:\.\.\/)+)version-catalog(?:\/src)?\/?["'`]/u.test(
        text,
      ) ||
      (/["'`]version-catalog["'`]/u.test(text) &&
        /["'`]catalog\.json["'`]/u.test(text)),
  },
  {
    file: FLAG_USAGE,
    names: (text) => text.includes("flag-usage.generated.json"),
  },
];

export type TaskSummary = {
  readonly taskId: string;
  readonly package: string;
  readonly task: string;
  /** Repository-relative package directory; "" for the root workspace. */
  readonly directory: string;
  readonly command: string;
  readonly cache: boolean;
  readonly dependencies: readonly string[];
  /** Repository-relative files this task hashes itself. */
  readonly inputs: readonly string[];
};

export type Workspace = { readonly name: string; readonly directory: string };

export type RepositoryModel = {
  /** Repository-relative files Turbo can hash (tracked or unignored). */
  readonly files: readonly string[];
  readonly workspaces: readonly Workspace[];
  readonly tasks: readonly TaskSummary[];
  /** Files whose change re-hashes every task (`globalDependencies`). */
  readonly isGlobal: (file: string) => boolean;
  readonly read: (file: string) => string | undefined;
  /** Repository-relative target of a workspace or `#` specifier. */
  readonly resolve: (specifier: string, fromFile: string) => string | undefined;
  readonly packageScripts: (workspace: string) => Record<string, string>;
  /** Cached scans by content; without it, files are scanned from `read`. */
  readonly scan?: (file: string) => SourceScan | undefined;
};

/**
 * Edges between repository files. `imports` are module specifiers, which a
 * type checker and a bundler follow; `mentions` are files opened at run time.
 */
export type ImportGraph = {
  readonly imports: ReadonlyMap<string, readonly string[]>;
  readonly mentions: ReadonlyMap<string, readonly string[]>;
  /** The files read by path that any task must hash when it reaches them. */
  readonly mentioned: ReadonlySet<string>;
};

export const CODE = /\.[cm]?[jt]sx?$/u;
const EMBEDDED = /\.(?:astro|vue|svelte|mdx)$/u;
const SCRIPT =
  /\.(?:[cm]?[jt]sx?|astro|vue|svelte|mdx|py|sh|bash|go|rs|java|kts?|swift|cs|rb|php)$/u;
export const BARE_SPECIFIER = /^(?:@[^/]+\/)?[^./#][^/]*/u;
const EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".d.ts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
];

/**
 * Module specifiers, type-only ones included. `ts.preProcessFile` misses
 * `export * as ns from` and `export type * as ns from`, so those, JSDoc
 * `@import` and `import.meta.resolve` are matched separately (a match in a
 * comment only adds an edge, which can only add a finding).
 */
function specifiersOf(file: string, text: string): string[] {
  const extra = [
    ...text.matchAll(
      /\bexport\s+(?:type\s+)?\*\s+as\s+[\w$]+\s+from\s*["']([^"']+)["']/gu,
    ),
    ...text.matchAll(/\bimport\.meta\.resolve\(\s*["']([^"']+)["']/gu),
    ...text.matchAll(/@import\s[^\n]*?\bfrom\s*["']([^"']+)["']/gu),
  ].map((match) => match[1] ?? "");
  if (EMBEDDED.test(file))
    return [
      ...extra,
      ...[
        ...text.matchAll(
          /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/gu,
        ),
      ].map((match) => match[1] ?? ""),
    ];
  return [
    ...extra,
    ...ts
      .preProcessFile(text, true, true)
      .importedFiles.map((entry) => entry.fileName),
  ];
}

/**
 * Paths, relative to the module's directory, that it opens:
 * `new URL("../x.json", import.meta.url)` and
 * `path.join(import.meta.dir, "..", "x.json")`.
 */
function relativeReadsOf(text: string): string[] {
  const reads = [
    ...text.matchAll(
      /\bnew\s+URL\(\s*["'`]([^"'`$]+)["'`]\s*,\s*import\.meta\.url\s*\)/gu,
    ),
  ].map((match) => match[1] ?? "");
  for (const match of text.matchAll(
    /import\.meta\.dir(?:name)?((?:\s*,\s*["'`][^"'`$]*["'`])+)/gu,
  )) {
    const segments = [
      ...(match[1] ?? "").matchAll(/["'`]([^"'`$]*)["'`]/gu),
    ].map((segment) => segment[1] ?? "");
    reads.push(path.posix.join(...segments));
  }
  return reads;
}

/** A relative specifier against the repository's files, as a bundler would. */
function resolveRelative(
  specifier: string,
  fromFile: string,
  fileSet: ReadonlySet<string>,
): string | undefined {
  const base = path.posix.join(path.posix.dirname(fromFile), specifier);
  const stems = [base];
  // TypeScript's ESM style names the emitted .js for a .ts source.
  const emitted = /\.([cm]?)js(x?)$/u.exec(base);
  if (emitted !== null)
    stems.push(
      `${base.slice(0, emitted.index)}.${emitted[1] ?? ""}ts${emitted[2] ?? ""}`,
    );
  for (const stem of stems)
    for (const extension of EXTENSIONS) {
      const file = stem + extension;
      if (fileSet.has(file)) return file;
      const index = `${stem}/index${extension}`;
      if (fileSet.has(index)) return index;
    }
  return undefined;
}

const transpilers = new Map<string, Bun.Transpiler>();
function withoutComments(file: string, text: string): string {
  const extension = path.extname(file).slice(1);
  const jsx = extension.endsWith("x");
  const typed = extension.includes("t");
  const loader = jsx ? (typed ? "tsx" : "jsx") : typed ? "ts" : "js";
  let transpiler = transpilers.get(loader);
  if (transpiler === undefined) {
    transpiler = new Bun.Transpiler({
      loader,
      deadCodeElimination: false,
      trimUnusedImports: false,
    });
    transpilers.set(loader, transpiler);
  }
  try {
    return transpiler.transformSync(text);
  } catch {
    // An unparsable file keeps its comments: a mention there still counts.
    return text;
  }
}

type GraphContext = {
  readonly model: RepositoryModel;
  readonly fileSet: ReadonlySet<string>;
  readonly workspaces: ReadonlySet<string>;
  /** A package's build inputs, which an unresolvable import of it reads. */
  readonly buildInputs: ReadonlyMap<string, readonly string[]>;
  readonly mentionedFiles: readonly MentionedFile[];
};

function resolveSpecifier(
  context: GraphContext,
  specifier: string,
  fromFile: string,
): readonly string[] {
  if (specifier.startsWith(".")) {
    const resolved = resolveRelative(specifier, fromFile, context.fileSet);
    return resolved === undefined ? [] : [resolved];
  }
  const bare = BARE_SPECIFIER.exec(specifier)?.[0] ?? "";
  // Third-party packages live outside the repository's files.
  if (!specifier.startsWith("#") && !context.workspaces.has(bare)) return [];
  const resolved = context.model.resolve(specifier, fromFile);
  if (resolved !== undefined)
    return context.fileSet.has(resolved) ? [resolved] : [];
  // An unbuilt dist/ export reads the build output, a function of its inputs.
  return (context.buildInputs.get(bare) ?? []).filter((target) =>
    context.fileSet.has(target),
  );
}

/**
 * What one source file can read, from its text alone, so a scan can be
 * cached by content. `relativeReads` are relative to the file's directory.
 */
export type SourceScan = {
  readonly specifiers: readonly string[];
  readonly relativeReads: readonly string[];
  /** The mentioned files its code (not its comments) names. */
  readonly named: readonly string[];
};

/** Which scanner applies to a file, or undefined for files it never reads. */
export function scanKind(file: string): "module" | "script" | undefined {
  if (CODE.test(file) || EMBEDDED.test(file)) return "module";
  return SCRIPT.test(file) ? "script" : undefined;
}

export function scanSource(
  file: string,
  text: string,
  mentionedFiles: readonly MentionedFile[] = MENTIONED_FILES,
): SourceScan {
  const module = scanKind(file) === "module";
  const candidates = mentionedFiles.filter((entry) => entry.names(text));
  const source =
    candidates.length > 0 && CODE.test(file)
      ? withoutComments(file, text)
      : text;
  return {
    specifiers: module ? specifiersOf(file, text) : [],
    relativeReads: module ? relativeReadsOf(text) : [],
    named: candidates
      .filter((entry) => entry.names(source))
      .map((entry) => entry.file),
  };
}

function runtimeReads(
  context: GraphContext,
  file: string,
  scan: SourceScan,
): string[] {
  const directory = path.posix.dirname(file);
  return [
    ...new Set([
      ...scan.relativeReads
        .map((read) => path.posix.join(directory, read))
        .filter((read) => context.fileSet.has(read)),
      ...scan.named.filter((named) => named !== file),
    ]),
  ];
}

export function buildImportGraph(
  model: RepositoryModel,
  mentionedFiles: readonly MentionedFile[] = MENTIONED_FILES,
): ImportGraph {
  const context: GraphContext = {
    model,
    fileSet: new Set(model.files),
    workspaces: new Set(model.workspaces.map((entry) => entry.name)),
    buildInputs: new Map(
      model.tasks
        .filter((task) => task.task === "build")
        .map((task) => [task.package, task.inputs]),
    ),
    mentionedFiles,
  };
  const scanOf =
    model.scan ??
    ((file: string) => {
      const text = model.read(file);
      return text === undefined
        ? undefined
        : scanSource(file, text, mentionedFiles);
    });
  const imports = new Map<string, string[]>();
  const mentions = new Map<string, string[]>();
  for (const file of model.files) {
    const kind = scanKind(file);
    const scan = kind === undefined ? undefined : scanOf(file);
    if (scan === undefined) continue;
    if (kind === "module") {
      imports.set(file, [
        ...new Set(
          scan.specifiers.flatMap((specifier) =>
            resolveSpecifier(context, specifier, file),
          ),
        ),
      ]);
    }
    const reads = runtimeReads(context, file, scan);
    if (reads.length > 0) mentions.set(file, reads);
  }
  return {
    imports,
    mentions,
    mentioned: new Set(mentionedFiles.map((entry) => entry.file)),
  };
}

/** Files read whole: package scripts, and Vite's page and configuration. */
export const CONFIGURATION =
  /(?:^|\/)(?:package\.json|index\.html|vite\.config\.[cm]?[jt]s)$/u;

const workspaceDirectories = new WeakMap<
  readonly Workspace[],
  ReadonlyMap<string, string>
>();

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
  return "//";
}
