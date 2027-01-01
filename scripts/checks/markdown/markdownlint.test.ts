import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const CONFIG_PATH = path.join(ROOT, ".markdownlint-cli2.jsonc");
const MARKDOWNLINT_BIN = path.join(
  ROOT,
  "node_modules",
  ".bin",
  "markdownlint-cli2",
);

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "markdownlint-fixture-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function runMarkdownlint(
  filePath: string,
): Promise<{ readonly exitCode: number; readonly output: string }> {
  const proc = Bun.spawn(
    [MARKDOWNLINT_BIN, "--config", CONFIG_PATH, filePath],
    {
      cwd: scratch,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, output: `${stdout}\n${stderr}` };
}

describe("markdownlint negative and positive fixtures", () => {
  test("passes valid Markdown and Starlight MDX with frontmatter", async () => {
    const validMd = path.join(scratch, "valid.md");
    const validMdx = path.join(scratch, "valid.mdx");
    await Bun.write(
      validMd,
      "# Title\n\nA paragraph with a [descriptive link](https://example.com).\n\n```ts\nconst x = 1;\n```\n",
    );
    await Bun.write(
      validMdx,
      '---\ntitle: Guide\ndescription: Valid Starlight MDX page.\n---\n\nimport Callout from "./Callout.astro";\n\n## Overview\n\n<Callout>Hello</Callout>\n',
    );

    const mdResult = await runMarkdownlint(validMd);
    const mdxResult = await runMarkdownlint(validMdx);
    expect(mdResult.exitCode).toBe(0);
    expect(mdxResult.exitCode).toBe(0);
  });

  test.each([
    ["hard tabs (MD010)", "broken-tabs.md", "# Title\n\n\tindented\n", "MD010"],
    [
      "missing blank lines around fenced code block (MD031)",
      "broken-fence.md",
      "# Title\n\nIntro:\n```ts\nconst x = 1;\n```\nOutro.\n",
      "MD031",
    ],
    [
      "duplicate sibling headings (MD024)",
      "broken-dup-heading.md",
      "# Title\n\n## Same\n\nText.\n\n## Same\n\nMore text.\n",
      "MD024",
    ],
    [
      "reversed link syntax in MDX (MD011)",
      "broken-link.mdx",
      "---\ntitle: Broken\n---\n\n(https://example.com)[example]\n",
      "MD011",
    ],
    [
      "non-descriptive link text in MDX (MD059)",
      "broken-link-text.mdx",
      "---\ntitle: Broken\n---\n\nRead more [here](https://example.com).\n",
      "MD059",
    ],
    [
      "inline markdownlint-disable is ignored when noInlineConfig is true",
      "broken-inline-disable.md",
      "<!-- markdownlint-disable MD010 -->\n\tindented\n",
      "MD010",
    ],
  ])("rejects %s with non-zero exit code", async (_label, name, body, rule) => {
    const filePath = path.join(scratch, name);
    await Bun.write(filePath, body);
    const result = await runMarkdownlint(filePath);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(rule);
  });
});
