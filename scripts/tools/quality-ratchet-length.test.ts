import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import {
  EXCLUDED_PATH_PREFIXES,
  FILE_LENGTH_LIMIT,
  isLengthChecked,
  physicalLines,
} from "./quality-ratchet-files.ts";
import { PHPSTAN_KEY } from "./quality-ratchet-phpstan.ts";
import { RULES } from "./quality-ratchet-rules.ts";
import {
  BASELINE_FILE,
  FILE_LENGTH_KEY,
  countLongFiles,
  parseBaseline,
  tightenCounts,
} from "./quality-ratchet.ts";

const SCRIPT = nodePath.join(import.meta.dirname, "quality-ratchet.ts");

const lines = (count: number, terminated = true) =>
  `${Array.from({ length: count }, (_, i) => `line ${String(i)}`).join("\n")}${terminated ? "\n" : ""}`;
const bytes = (text: string) => new TextEncoder().encode(text);

describe("physicalLines", () => {
  test("counts newlines, plus an unterminated last line", () => {
    expect(physicalLines(bytes(""))).toBe(0);
    expect(physicalLines(bytes("a\n"))).toBe(1);
    expect(physicalLines(bytes("a"))).toBe(1);
    expect(physicalLines(bytes("a\nb"))).toBe(2);
    expect(physicalLines(bytes("\n\n"))).toBe(2);
    expect(physicalLines(bytes(lines(600, false)))).toBe(600);
  });
});

describe("isLengthChecked", () => {
  test.each([
    "packages/a/src/Main.java",
    "packages/a/src/lib.rs",
    "packages/a/main.go",
    "packages/a/Program.cs",
    "packages/a/app.py",
    "packages/a/Build.swift",
    "packages/a/style.css",
    "packages/a/main.js",
    "packages/a/main.mjs",
    "packages/a/View.astro",
    "packages/a/View.xaml",
    "packages/a/run.sh",
    "packages/a/page.php",
    "packages/a/Dockerfile",
    "packages/a/Dockerfile.dev",
    "packages/a/the.Dockerfile",
    "packages/the-storm/plugin/dist/Hand.java",
  ])("reads %s", (path) => {
    expect(isLengthChecked(path)).toBe(true);
  });

  test.each([
    "packages/a/x.ts",
    "packages/a/x.tsx",
    "packages/a/x.mts",
    "packages/a/x.cts",
    "packages/a/x.d.ts",
    "packages/a/x.test.ts",
    "packages/a/migrations/0001.sql",
    "packages/a/notes.md",
    "packages/a/data.json",
    "packages/a/values.yaml",
    "packages/a/Cargo.toml",
    "packages/a/patch-notes.html",
    "packages/a/main.tf",
    "packages/a/generated/Client.java",
    "packages/a/Generated/Protocol.swift",
    "packages/a/x.generated.swift",
    "packages/discord-video-stream/src/x.js",
    "sandbox/archive/x.rs",
  ])("ignores %s", (path) => {
    expect(isLengthChecked(path)).toBe(false);
  });
});

describe("countLongFiles", () => {
  test("lists only files over the limit, with their physical lines", async () => {
    const files = new Map([
      ["packages/a/At.java", bytes(lines(FILE_LENGTH_LIMIT))],
      ["packages/a/Over.java", bytes(lines(FILE_LENGTH_LIMIT + 1))],
      ["packages/a/NoNewline.rs", bytes(lines(FILE_LENGTH_LIMIT + 1, false))],
      ["packages/a/big.ts", bytes(lines(900))],
      ["packages/a/m.sql", bytes(lines(900))],
      ["packages/a/generated/G.java", bytes(lines(900))],
      ["packages/a/x.generated.swift", bytes(lines(900))],
    ]);
    const long = await countLongFiles([...files.keys()], async (path) => {
      const found = files.get(path);
      if (found === undefined) throw new Error(`unexpected read: ${path}`);
      return found;
    });
    expect([...long]).toEqual([
      ["packages/a/Over.java", 501],
      ["packages/a/NoNewline.rs", 501],
    ]);
  });
});

describe("tightenCounts", () => {
  test("lowers, drops, and never adds or raises", () => {
    const tightened = tightenCounts(
      { "a.java": 700, "b.java": 600, "c.java": 600, "d.java": 600 },
      new Map([
        ["a.java", 650],
        ["b.java", 700],
        ["c.java", 600],
        ["new.java", 900],
      ]),
    );
    expect(tightened).toEqual({ "a.java": 650, "b.java": 600, "c.java": 600 });
  });
});

/** The gate run as the repository runs it, against a throwaway git tree. */
describe("the file-length gate", { timeout: 60_000 }, () => {
  let repo = "";

  const write = async (file: string, content: string) => {
    await mkdir(nodePath.dirname(nodePath.join(repo, file)), {
      recursive: true,
    });
    await writeFile(nodePath.join(repo, file), content);
  };
  /** The baseline, plus a long file at every excluded path (a stale exclusion fails). */
  const baseline = async (lengths: Record<string, number>) => {
    for (const prefix of EXCLUDED_PATH_PREFIXES) {
      await write(
        prefix.endsWith("/") ? `${prefix}vendored.js` : prefix,
        lines(900),
      );
    }
    await write(
      BASELINE_FILE,
      JSON.stringify({
        ...Object.fromEntries(RULES.map((rule) => [rule.key, {}])),
        [FILE_LENGTH_KEY]: lengths,
        [PHPSTAN_KEY]: {},
      }),
    );
  };
  const gate = async (...args: string[]) => {
    const child = Bun.spawn(["bun", SCRIPT, ...args], {
      cwd: repo,
      windowsHide: true,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, out, err };
  };
  const track = async () => {
    for (const args of [
      ["add", "-A"],
      ["commit", "-qm", "fixture"],
    ]) {
      const git = Bun.spawn(
        ["git", "-c", "user.email=t@example.com", "-c", "user.name=t", ...args],
        { cwd: repo, windowsHide: true },
      );
      await git.exited;
    }
  };

  beforeEach(async () => {
    repo = await mkdtemp(nodePath.join(tmpdir(), "file-length-"));
    const init = Bun.spawn(["git", "init", "-q"], {
      cwd: repo,
      windowsHide: true,
    });
    await init.exited;
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("passes when every long file is listed at its length", async () => {
    await write("packages/a/Big.java", lines(501));
    await write("packages/a/Small.java", lines(500));
    await baseline({ "packages/a/Big.java": 501 });
    await track();
    const result = await gate();
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toContain("file-length: 1 / 1 files over 500 lines");
  });

  test("fails for a new file over the limit", async () => {
    await write("packages/a/Fresh.rs", lines(501));
    await baseline({});
    await track();
    const result = await gate();
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      "file-length found in unallowed file: packages/a/Fresh.rs (501 lines)",
    );
  });

  test("fails for a listed file that grew", async () => {
    await write("packages/a/Big.java", lines(502));
    await baseline({ "packages/a/Big.java": 501 });
    await track();
    const result = await gate();
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      "file-length count increased in packages/a/Big.java (502 > 501 allowed)",
    );
  });

  test("fails for a stale entry until the baseline is tightened", async () => {
    await write("packages/a/Shrunk.go", lines(520));
    await write("packages/a/Split.go", lines(500));
    await baseline({ "packages/a/Shrunk.go": 600, "packages/a/Split.go": 510 });
    await track();
    const stale = await gate();
    expect(stale.code).toBe(1);
    expect(stale.err).toContain(
      "packages/a/Shrunk.go has 520 lines but 600 allowed — tighten to 520",
    );
    expect(stale.err).toContain(
      "packages/a/Split.go no longer exceeds the limit but is allowed 510 lines — remove the entry",
    );

    const tightened = await gate("--tighten-file-length");
    expect(tightened.code).toBe(0);
    const fixed = await gate();
    expect(fixed.err).toBe("");
    expect(fixed.code).toBe(0);
    const text = await Bun.file(nodePath.join(repo, BASELINE_FILE)).text();
    const written = parseBaseline(text);
    expect(written[FILE_LENGTH_KEY]).toEqual({ "packages/a/Shrunk.go": 520 });
  });

  test("ignores generated code, SQL, TypeScript and untracked files", async () => {
    await write("packages/a/generated/G.java", lines(900));
    await write("packages/a/x.generated.swift", lines(900));
    await write("packages/a/0001.sql", lines(900));
    await write("packages/a/big.ts", lines(900));
    await baseline({});
    await track();
    await write("packages/a/Untracked.java", lines(900));
    const result = await gate();
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
  });
});
