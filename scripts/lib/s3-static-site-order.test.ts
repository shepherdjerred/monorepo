import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { s3SyncStaticSite } from "./s3-static-site.ts";

// A stand-in `aws` on PATH: it records its arguments, one command per line,
// and refuses the command the test names in FAILING.
const FAKE_AWS = `#!/bin/sh
files=pages
action="$2"
for arg in "$@"; do
  case "$arg" in
    --include) files=assets ;;
    --delete) action="sync and prune" ;;
  esac
done
printf '%s\\t' "$action $files" "$@" >> "$AWS_LOG"
printf '\\n' >> "$AWS_LOG"
if [ "$action $files" = "$FAILING" ]; then
  echo "upload refused" >&2
  exit 1
fi
`;

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "s3-static-site-order-"));
  await writeFile(path.join(directory, "aws"), FAKE_AWS);
  await chmod(path.join(directory, "aws"), 0o755);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

type Command = { step: string; args: string[] };

/** The commands that ran, each named by what it does, in published order. */
async function commands(): Promise<Command[]> {
  const log = await readFile(path.join(directory, "log"), "utf8");
  return log
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [step = "", ...args] = line.trimEnd().split("\t");
      return { step, args };
    });
}

async function steps(): Promise<string[]> {
  const ran = await commands();
  return ran.map(({ step }) => step);
}

async function publish(
  options: Partial<Parameters<typeof s3SyncStaticSite>[0]> = {},
  failing = "",
): Promise<void> {
  await s3SyncStaticSite({
    source: path.join(directory, "release"),
    bucket: "scout-frontend",
    endpoint: "https://s3.example.test",
    immutablePrefixes: ["_astro/", "app/assets/"],
    extraExcludes: [".release-version"],
    cwd: directory,
    env: {
      PATH: `${directory}:/usr/bin:/bin`,
      AWS_LOG: path.join(directory, "log"),
      FAILING: failing,
    },
    dryRun: false,
    haveCreds: true,
    ...options,
  });
}

const FORCED = ["cp assets", "sync assets", "sync and prune pages", "cp pages"];

test("a forced publish uploads assets, then prunes, then overwrites pages", async () => {
  await publish({ forceMutableUpload: true });
  expect(await steps()).toEqual(FORCED);
});

test("an unforced publish uploads assets before pages", async () => {
  await publish();
  expect(await steps()).toEqual(["sync assets", "sync and prune pages"]);
});

test("a dry run previews the same commands in the same order", async () => {
  await publish({ forceMutableUpload: true, dryRun: true });
  expect(await steps()).toEqual(FORCED);
  for (const { args } of await commands()) expect(args).toContain("--dryrun");
});

test("a site without fingerprinted assets prunes before its overwrite", async () => {
  await publish({ forceMutableUpload: true, immutablePrefixes: [] });
  expect(await steps()).toEqual(["sync and prune pages", "cp pages"]);
});

test("page commands never touch assets or files the deploy does not own", async () => {
  await publish({ forceMutableUpload: true });
  const ran = await commands();
  const pages = ran.filter(({ step }) => step.endsWith("pages"));
  expect(pages).toHaveLength(2);
  for (const { args } of pages) {
    const excluded = args.filter((_, i) => args[i - 1] === "--exclude");
    expect(excluded).toEqual(["_astro/*", "app/assets/*", ".release-version"]);
  }
});

test.each([
  { forceMutableUpload: true, failing: "cp assets", ran: ["cp assets"] },
  {
    forceMutableUpload: true,
    failing: "sync assets",
    ran: ["cp assets", "sync assets"],
  },
  { forceMutableUpload: false, failing: "sync assets", ran: ["sync assets"] },
])(
  "a failed $failing leaves the pages alone (forced: $forceMutableUpload)",
  async ({ forceMutableUpload, failing, ran }) => {
    await expect(publish({ forceMutableUpload }, failing)).rejects.toThrow(
      "upload refused",
    );
    expect(await steps()).toEqual(ran);
  },
);
