import path from "node:path";
import { z } from "zod";

const dates = z.record(
  z.string().startsWith("src/content/docs/"),
  z.int().positive().max(8_640_000_000_000_000),
);
const receipt = z.strictObject({
  version: z.literal(1),
  commit: z.string().regex(/^[a-f0-9]{40}$/u),
  wiki: dates,
  scout: dates,
});

/** Ordinary developer checkouts leave Starlight in charge of its Git input. */
export async function pageDateEnvironment(
  root: string,
  expected = Bun.env["CI_COMMIT_SHA"],
) {
  const file = Bun.file(path.join(root, ".git", "ci-page-dates.json"));
  if (!(await file.exists())) return {};
  const input = receipt.parse(await file.json());
  const result = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `git rev-parse HEAD failed: ${result.stderr.toString("utf8")}`,
    );
  }
  const head = result.stdout.toString("utf8").trim();
  if (input.commit !== head || (expected !== undefined && head !== expected))
    throw new Error("Documentation dates differ from the requested checkout");
  return {
    WIKI_PAGE_DATES: JSON.stringify(input.wiki),
    SCOUT_PAGE_DATES: JSON.stringify(input.scout),
  };
}
