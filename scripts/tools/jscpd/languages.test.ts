import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import {
  clonesByLanguage,
  loadScans,
  readLanguagesFile,
  REPO_ROOT,
  runScan,
} from "./languages.ts";
import { type Clone, evaluateBaseline } from "./ratchet.ts";
import { readScan, scanName, writeScan } from "./scan.ts";

/**
 * Names for generated statements. `seed` keeps two files different; the same
 * seed makes them clones.
 */
function names(seed: string): string[] {
  return Array.from({ length: 40 }, (_, index) => `${seed}${String(index)}`);
}

function lines(seed: string, line: (name: string) => string): string {
  return names(seed)
    .map((name) => line(name))
    .join("\n");
}

const statements = {
  astro: (seed) =>
    `---\nconst title = "${seed}";\n---\n<main>\n${lines(seed, (n) => `  <p class="${n}" id="${n}">${n}</p>`)}\n</main>\n`,
  csharp: (seed) =>
    `class ${seed} {\n  void Run() {\n${lines(seed, (n) => `    var ${n} = Load(${n});`)}\n  }\n}\n`,
  css: (seed) => lines(seed, (n) => `.${n} {\n  width: 1px;\n}`),
  go: (seed) =>
    `func ${seed}() {\n${lines(seed, (n) => `\t${n} := load(${n})`)}\n}\n`,
  java: (seed) =>
    `class ${seed} {\n  void run() {\n${lines(seed, (n) => `    var ${n} = load(${n});`)}\n  }\n}\n`,
  javascript: (seed) => lines(seed, (n) => `const ${n} = load("${n}");`),
  kotlin: (seed) =>
    `fun ${seed}() {\n${lines(seed, (n) => `    val ${n} = load(${n})`)}\n}\n`,
  lua: (seed) => lines(seed, (n) => `local ${n} = load("${n}")`),
  php: (seed) => `<?php\n${lines(seed, (n) => `$${n} = load('${n}');`)}\n`,
  powershell: (seed) => lines(seed, (n) => `$${n} = Get-Item -Path $${n}`),
  python: (seed) => lines(seed, (n) => `${n} = load("${n}")`),
  rust: (seed) =>
    `fn ${seed}() {\n${lines(seed, (n) => `    let ${n} = load(${n});`)}\n}\n`,
  shell: (seed) => lines(seed, (n) => `${n}="$(load "${n}")"`),
  swift: (seed) =>
    `func ${seed}() {\n${lines(seed, (n) => `    let ${n} = load(${n})`)}\n}\n`,
  typescript: (seed) => lines(seed, (n) => `const ${n} = load("${n}");`),
} satisfies Record<string, (seed: string) => string>;

/** The same import statements in every file of a language, long enough to clone. */
const imports = {
  astro: `---\n${lines("dep", (n) => `import ${n} from "./${n}.astro";`)}\n---\n`,
  csharp: `using static System.Math;\n${lines("dep", (n) => `using ${n} = Example.${n}<int>;\nglobal using Example.${n};`)}\n`,
  go: `package demo\n\nimport "fmt"\n\nimport (\n${lines("dep", (n) => `\t${n} "example.com/${n}"`)}\n)\n`,
  java: `package demo;\n\n${lines("dep", (n) => `import com.example.${n};`)}\n`,
  javascript: `${lines("dep", (n) => `import {\n  ${n},\n} from "./${n}.js";`)}\n`,
  kotlin: `package demo\n\n${lines("dep", (n) => `import com.example.${n}`)}\n`,
  // Closed again, because the PHP body opens its own tag.
  php: `<?php\ndeclare(strict_types=1);\n\nnamespace Demo\\Pages;\n\n${lines("dep", (n) => `use Demo\\{${n}, Other};\nuse function Demo\\${n};`)}\n?>\n`,
  python: `${lines("dep", (n) => `from ${n} import a, b`)}\nfrom deps import (\n${lines("dep", (n) => `    ${n},`)}\n)\n`,
  rust: `extern crate demo;\n${lines("dep", (n) => `pub(crate) use crate::{\n    ${n},\n    other::*,\n};\nuse demo::${n} as _;`)}\n`,
  swift: `${lines("dep", (n) => `@testable import ${n}`)}\n`,
} satisfies Record<string, string>;

/** Code that starts like an import. Each entry alone must be a clone. */
const lookalikes = [
  {
    language: "csharp",
    code: "using declarations",
    text: lines("item", (n) => `using var ${n} = Load();`),
  },
  {
    language: "csharp",
    code: "typed using declarations",
    text: lines("item", (n) => `using Stream ${n} = Load();`),
  },
  {
    language: "csharp",
    code: "using statements",
    text: lines("item", (n) => `using (${n}) { }`),
  },
  {
    language: "php",
    code: "closures",
    text: `<?php\n${lines("item", (n) => `$${n} = function ()\nuse ($${n}) {};`)}`,
  },
  {
    language: "php",
    code: "traits",
    text: `<?php\nclass Demo\n{\n${lines("item", (n) => `    use ${n};`)}\n}`,
  },
  {
    language: "php",
    code: "declare blocks",
    text: `<?php\n${lines("item", (n) => `declare(ticks=1) { ${n}(); }`)}`,
  },
  {
    language: "rust",
    code: "functions named use",
    text: lines("item", (n) => `use_item!(${n});\nuser::${n}();`),
  },
];

const scans = await loadScans();
const languages = Object.fromEntries(
  scans.flatMap((scan) => Object.entries(scan.languages)),
);
const extensions = Object.entries(languages).flatMap(([language, entry]) =>
  entry.extensions.map((extension) => ({ language, extension })),
);
const generators: Record<string, (seed: string) => string> = statements;
const importHeaders: Record<string, string> = imports;

function body(language: string, seed: string): string {
  const generate = generators[language];
  if (generate === undefined) {
    throw new Error(`add a fixture for ${language} to languages.test.ts`);
  }
  return generate(seed);
}

const roots: string[] = [];

/** A tree with two files per extension, scanned with the real config. */
async function scanTree(
  text: (language: string, extension: string, side: string) => string,
  configure: (config: Record<string, unknown>) => Record<string, unknown> = (
    config,
  ) => config,
): Promise<Map<string, Clone[]>> {
  const root = await mkdtemp(path.join(tmpdir(), "jscpd-languages-"));
  roots.push(root);
  const { paths } = await readLanguagesFile();
  await Promise.all(paths.map((entry) => mkdir(path.join(root, entry))));
  await Bun.write(
    path.join(root, ".jscpd.json"),
    Bun.file(path.join(REPO_ROOT, ".jscpd.json")),
  );
  for (const { language, extension } of extensions) {
    for (const side of ["left", "right"]) {
      await Bun.write(
        // Under dist, where The Storm's hand-written Java lives; TypeScript's
        // own config ignores that name.
        path.join(
          root,
          "packages",
          language === "typescript" ? "src" : "dist",
          `${side}_${extension}.${extension}`,
        ),
        text(language, extension, side),
      );
    }
  }
  const results = await Promise.all(
    scans.map((scan) =>
      runScan(
        typeof scan.config === "string"
          ? scan
          : { ...scan, config: configure(scan.config) },
        root,
      ),
    ),
  );
  return new Map(results.flatMap((result) => [...result]));
}

afterAll(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("a new clone", () => {
  let cloned: Map<string, Clone[]>;
  let distinct: Map<string, Clone[]>;

  beforeAll(async () => {
    [cloned, distinct] = await Promise.all([
      // The imports come first, so this also proves that ignoring them does
      // not swallow the code that follows.
      scanTree(
        (language, extension) =>
          (importHeaders[language] ?? "") + body(language, extension),
      ),
      scanTree((language, extension, side) =>
        body(language, `${side}${extension}`),
      ),
    ]);
  });

  test.each(extensions)(
    "fails $language in .$extension files",
    ({ language, extension }) => {
      const clones = (cloned.get(language) ?? []).filter((clone) =>
        clone.firstFile.endsWith(`.${extension}`),
      );
      const { failures } = evaluateBaseline(clones, { pairs: {} }, "baseline");

      expect(failures[0]).toContain("FAIL: new duplication between");
      expect(failures[0]).toContain(`_${extension}.${extension}`);
    },
  );

  test.each(Object.keys(languages))(
    "is not reported for different %s files",
    (language) => {
      expect(distinct.get(language)).toEqual([]);
    },
  );
});

describe("TypeScript threshold", () => {
  test("fails on a 65-69 token clone that passed under the 70-token threshold", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "jscpd-ts-threshold-"));
    roots.push(root);
    await Promise.all([
      mkdir(path.join(root, "packages", "src"), { recursive: true }),
      mkdir(path.join(root, "scripts"), { recursive: true }),
    ]);
    await Bun.write(
      path.join(root, ".jscpd.json"),
      Bun.file(path.join(REPO_ROOT, ".jscpd.json")),
    );
    const fixture = `${Array.from(
      { length: 8 },
      (_, index) =>
        `const item${String(index)} = load("item${String(index)}");`,
    ).join("\n")}\nvoid item0;\n`;
    await Promise.all([
      Bun.write(path.join(root, "packages", "src", "left.ts"), fixture),
      Bun.write(path.join(root, "packages", "src", "right.ts"), fixture),
    ]);

    const tsScan = scans.find((scan) => "typescript" in scan.languages);
    if (tsScan === undefined) {
      throw new Error("typescript scan not found");
    }
    const scanned = await runScan(tsScan, root);
    const clones = scanned.get("typescript") ?? [];

    expect(clones).toHaveLength(1);
    expect(clones[0]?.tokens).toBeGreaterThanOrEqual(65);
    expect(clones[0]?.tokens).toBeLessThan(70);

    const { failures } = evaluateBaseline(
      clones,
      { pairs: {} },
      ".jscpd-baseline.json",
    );
    expect(failures[0]).toContain("FAIL: new duplication between");
  });
});

/** Files that share only their imports. */
const withImports = (
  language: string,
  extension: string,
  side: string,
): string =>
  (importHeaders[language] ?? "") + body(language, `${side}${extension}`);

/** What to compare between two trees, whose paths differ. */
function sizes(clones: Clone[] | undefined): string[] {
  return (clones ?? []).map(
    ({ firstRange, tokens }) => `${firstRange} ${String(tokens)}`,
  );
}

describe("import statements", () => {
  test("are not duplication, though without the patterns they would be", async () => {
    const [ignored, counted] = await Promise.all([
      scanTree(withImports),
      scanTree(withImports, (config) => ({ ...config, ignorePattern: [] })),
    ]);

    for (const language of Object.keys(imports)) {
      expect([language, ignored.get(language)]).toEqual([language, []]);
      expect([language, counted.get(language)?.length]).not.toEqual([
        language,
        0,
      ]);
    }
  });

  test.each(lookalikes)(
    "$language $code are still counted in full",
    async ({ language, text }) => {
      const tree = (name: string, extension: string, side: string): string =>
        name === language ? text : body(name, `${side}${extension}`);
      const [ignored, counted] = await Promise.all([
        scanTree(tree),
        scanTree(tree, (config) => ({ ...config, ignorePattern: [] })),
      ]);

      expect(ignored.get(language)).toHaveLength(1);
      expect(sizes(ignored.get(language))).toEqual(
        sizes(counted.get(language)),
      );
    },
  );

  test("have a fixture for every language that ignores them", async () => {
    const { scans: configured } = await readLanguagesFile();
    expect(
      configured
        .filter((scan) => scan.ignorePattern.length > 0)
        .flatMap((scan) => Object.keys(scan.languages))
        .toSorted(),
    ).toEqual(Object.keys(imports).toSorted());
  });
});

describe("clonesByLanguage", () => {
  const go = { go: { formats: ["go"], extensions: ["go"] } };

  test.each([[{}], [{ go: { sources: 0 } }]])(
    "refuses a language with no files read: %j",
    (formats) => {
      expect(() =>
        clonesByLanguage({ duplicates: [], statistics: { formats } }, go, "/"),
      ).toThrow("jscpd read no go files");
    },
  );

  test("fails a real scan of a tree with no files", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "jscpd-empty-"));
    roots.push(root);
    const { paths } = await readLanguagesFile();
    await Promise.all(paths.map((entry) => mkdir(path.join(root, entry))));
    for (const scan of scans.filter(
      ({ config }) => typeof config !== "string",
    )) {
      await expect(runScan(scan, root)).rejects.toThrow("jscpd read no");
    }
  });
});

function swiftBlock(seed: string): string {
  return lines(seed, (n) => `let ${n} = load(${n})`);
}

test("Windows gives a shared Swift fragment the same pair and token budget as Unix", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jscpd-order-"));
  roots.push(root);
  const scan = scans.find((entry) => "swift" in entry.languages);
  if (
    scan?.languages["swift"] === undefined ||
    typeof scan.config === "string"
  ) {
    throw new Error("Swift scan not found");
  }
  const swift = {
    ...scan,
    paths: ["packages"],
    languages: { swift: scan.languages["swift"] },
  };
  const bridge = "packages/A.swift";
  const phone = "packages/Facet/B.swift";
  const watch = "packages/FacetWatch/C.swift";
  const shared = swiftBlock("shared");
  const outer = `${swiftBlock("before")}\n${shared}`;
  await Bun.write(path.join(root, bridge), shared);
  await Bun.write(path.join(root, phone), outer);
  await Bun.write(path.join(root, watch), outer);
  const scanned = await runScan(swift, root, "\\");
  const clones = scanned.get("swift") ?? [];
  // The longer B/C match subsumes A's match against the last file read.
  expect(clones.map(({ pair, tokens }) => [pair, tokens])).toEqual([
    [`${bridge}|${phone}`, 280],
    [`${phone}|${watch}`, 560],
  ]);
  const baseline = {
    pairs: {
      [`${bridge}|${phone}`]: { clones: 1, tokens: 279 },
      [`${phone}|${watch}`]: { clones: 1, tokens: 560 },
    },
  };
  expect(evaluateBaseline(clones, baseline, "swift").increasedPairs).toEqual([
    `${bridge}|${phone}`,
  ]);

  // If a filter drops even an unrelated file on replay the result is invalid.
  await Bun.write(path.join(root, "packages/D.swift"), swiftBlock("unique"));
  await expect(
    runScan(
      { ...swift, config: { ...scan.config, ignore: ["**/0000000001.swift"] } },
      root,
      "\\",
    ),
  ).rejects.toThrow("changed its source set");
});

/** Whether any of the globs matches a path. */
function matcher(patterns: string[]): (file: string) => boolean {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return (file) => globs.some((glob) => glob.match(file));
}

async function trackedFiles(): Promise<string[]> {
  const listing = await Bun.$`git ls-files -z`.cwd(REPO_ROOT).quiet();
  return listing.stdout.toString().split("\0").filter(Boolean);
}

/** The tracked files the scans of `.jscpd-languages.json` read. */
async function scannedFiles(): Promise<string[]> {
  const { paths, ignore } = await readLanguagesFile();
  const isIgnored = matcher(ignore);
  const read = new Set(
    extensions
      .filter(({ language }) => language !== "typescript")
      .map(({ extension }) => `.${extension}`),
  );
  const files = await trackedFiles();
  return files.filter(
    (file) =>
      paths.some((entry) => file.startsWith(`${entry}/`)) &&
      read.has(path.extname(file)) &&
      !isIgnored(file),
  );
}

describe("repository wiring", () => {
  test("restores a scan report and rejects a different language", async () => {
    const scan = scans.find((candidate) => scanName(candidate) === "java");
    if (scan === undefined) throw new Error("The Java scan is missing");
    const root = await mkdtemp(path.join(tmpdir(), "jscpd-cached-"));
    try {
      for (const directory of scan.paths) {
        await mkdir(path.join(root, directory), { recursive: true });
      }
      const file = path.join(root, ".cache", "jscpd", "java.json");
      await Bun.write(
        path.join(root, "packages", "Fixture.java"),
        `class Fixture {
${Array.from({ length: 30 }, (_, index) => `int field${String(index)} = ${String(index)};`).join("\n")}
}\n`,
      );
      await writeScan("java", root);
      expect(await readScan(scan, root)).toEqual(new Map([["java", []]]));
      await expect(writeScan("unknown", root)).rejects.toThrow(
        "Unknown jscpd scan",
      );
      await Bun.write(file, '{"typescript":[]}');
      await expect(readScan(scan, root)).rejects.toThrow(
        "Unexpected languages",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  const TurboSchema = z.object({
    tasks: z.record(
      z.string(),
      z.object({
        inputs: z.array(z.string()).optional(),
        dependsOn: z.array(z.string()).optional(),
        outputs: z.array(z.string()).optional(),
      }),
    ),
  });

  test("every scanned file is a Turbo input, or a cached pass hides its change", async () => {
    const { tasks } = TurboSchema.parse(
      Bun.JSONC.parse(
        await readFile(path.join(REPO_ROOT, "turbo.json"), "utf8"),
      ),
    );
    expect(tasks["//#jscpd"]?.dependsOn).toEqual(
      scans.map((scan) => "//#jscpd:" + scanName(scan)),
    );
    const files = await scannedFiles();
    expect(files).toContain("packages/the-storm/plugin/dist/build.gradle.kts");
    for (const scan of scans) {
      const name = scanName(scan);
      const task = tasks["//#jscpd:" + name];
      expect(task?.outputs).toEqual([`.cache/jscpd/${name}.json`]);
      const inputs = task?.inputs ?? [];
      const includes = matcher(inputs.filter((glob) => !glob.startsWith("!")));
      const excludes = matcher(
        inputs
          .filter((glob) => glob.startsWith("!"))
          .map((glob) => glob.slice(1)),
      );
      const suffixes = new Set(
        Object.values(scan.languages).flatMap(
          (language) => language.extensions,
        ),
      );
      const targets =
        name === "typescript"
          ? ["scripts/example.ts", "packages/example/file.tsx"]
          : files;
      expect(
        targets.filter(
          (file) =>
            (includes(file) && !excludes(file)) !==
            suffixes.has(path.extname(file).slice(1)),
        ),
      ).toEqual([]);
    }
  });

  test("every scanned file and config starts the pre-commit hook", async () => {
    const config: unknown = parse(
      await readFile(path.join(REPO_ROOT, "lefthook.yml"), "utf8"),
    );
    const glob = /"name":"jscpd","glob":"(?<glob>[^"]+)"/u.exec(
      JSON.stringify(config),
    )?.groups?.["glob"];
    if (glob === undefined) throw new Error("lefthook.yml has no jscpd job");
    const isTrigger = matcher([glob]);
    const files = [
      ".jscpd.json",
      ".jscpd-languages.json",
      ".jscpd-baseline.json",
      ".jscpd-baseline.java.json",
      ...(await scannedFiles()),
    ];

    expect(files.filter((file) => !isTrigger(file))).toEqual([]);
  });

  test("every ignore matches a tracked file", async () => {
    const [{ ignore }, files] = await Promise.all([
      readLanguagesFile(),
      trackedFiles(),
    ]);
    expect(
      ignore.filter((entry) => {
        const isMatch = matcher([entry]);
        return !files.some((file) => isMatch(file));
      }),
    ).toEqual([]);
  });
});
