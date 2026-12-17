import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const remote = "https://github.com/shepherdjerred/monorepo.git";
const dayMs = 86_400_000;

async function git(directory: string, args: string[], signal: AbortSignal) {
  const process = Bun.spawn(["git", ...args], {
    cwd: directory,
    env: {
      PATH: Bun.env["PATH"] ?? "/usr/bin:/bin",
      HOME: directory,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
    stdout: "pipe",
    stderr: "ignore",
    signal,
    windowsHide: true,
  });
  const [code, stdout] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
  ]);
  if (code !== 0)
    throw new Error(
      `Storm commit history: git ${args[0] ?? "command"} failed (${String(code)})`,
    );
  return stdout.trimEnd();
}

async function withHistoryDirectory<T>(run: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(path.join(tmpdir(), "storm-news-history-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function pinStormMain(signal: AbortSignal) {
  return await withHistoryDirectory(async (directory) => {
    const row = await git(
      directory,
      ["ls-remote", "--exit-code", remote, "refs/heads/main"],
      signal,
    );
    const match = /^([a-f0-9]{40})\trefs\/heads\/main$/.exec(row);
    if (match?.[1] === undefined)
      throw new Error("Cannot pin exactly one Storm main commit");
    return match[1];
  });
}

export function parseStormCommitLog(log: string) {
  if (log === "") return [];
  if (!log.startsWith("\u{0}"))
    throw new Error("Storm commit log is missing its record boundary");
  return log
    .slice(1)
    .split("\u{0}\u{0}")
    .map((row) => {
      const [sha, authored, subject, ...files] = row.split("\u{0}");
      if (
        sha === undefined ||
        authored === undefined ||
        subject === undefined ||
        !/^[a-f0-9]{40}$/.test(sha) ||
        !/^\d+$/.test(authored) ||
        !Number.isSafeInteger(Number(authored))
      )
        throw new Error("Malformed Storm history record");
      return {
        sha,
        committedAt: Number(authored) * 1000,
        subject,
        files: files.map((file) => file.replace(/^\n/, "")).filter(Boolean),
      };
    });
}

export async function readStormCommitHistory(
  head: string,
  through: string,
  signal: AbortSignal,
) {
  if (!/^[a-f0-9]{40}$/.test(head))
    throw new Error("Expected a full Git commit ID");
  const end = Date.parse(through);
  const start = end - 8 * dayMs;
  return await withHistoryDirectory(async (directory) => {
    await git(directory, ["init", "--bare", "."], signal);
    await git(
      directory,
      [
        "-c",
        "protocol.version=2",
        "fetch",
        "--no-tags",
        "--filter=blob:none",
        `--shallow-since=${new Date(start - 7 * dayMs).toISOString()}`,
        remote,
        head,
      ],
      signal,
    );
    const fetched = await git(directory, ["rev-parse", "FETCH_HEAD"], signal);
    if (fetched !== head)
      throw new Error("Storm commit fetch did not return the pinned revision");
    if (
      (await git(
        directory,
        ["rev-parse", "--is-shallow-repository"],
        signal,
      )) === "true"
    ) {
      const boundary = await readFile(path.join(directory, "shallow"), "utf8");
      const shallow = boundary.trim().split("\n");
      for (const edge of shallow) {
        if (!/^[a-f0-9]{40}$/.test(edge))
          throw new Error("Git returned an invalid shallow boundary");
        const timestamp =
          Number(
            await git(directory, ["show", "-s", "--format=%ct", edge], signal),
          ) * 1000;
        if (!Number.isFinite(timestamp) || timestamp >= start)
          throw new Error(
            "Fetched Storm history does not cover the full eight-day window",
          );
      }
    }
    const log = await git(
      directory,
      [
        "log",
        "--format=%x00%H%x00%ct%x00%s",
        "--name-only",
        "-z",
        "--diff-merges=first-parent",
        `--since-as-filter=${new Date(start).toISOString()}`,
        head,
      ],
      signal,
    );
    return parseStormCommitLog(log).filter(
      (commit) => start <= commit.committedAt && commit.committedAt <= end,
    );
  });
}
