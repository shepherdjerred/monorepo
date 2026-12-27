import { describe, expect, test } from "vitest";
import {
  MAIN_REPO_SYNC_INTERVAL_MS,
  syncMainRepoIfDue,
  type GitRunResult,
} from "#lib/agent/daemon/repo-sync.ts";

const ok = (stdout = ""): GitRunResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr = "error"): GitRunResult => ({
  code: 1,
  stdout: "",
  stderr,
});

function makeMockGit(
  responses: Readonly<Record<string, GitRunResult>>,
  calls?: string[],
) {
  return (_cwd: string, args: readonly string[]): Promise<GitRunResult> => {
    const key = args.join(" ");
    calls?.push(key);
    const hit = responses[key];
    return Promise.resolve(hit ?? fail(`unexpected: ${key}`));
  };
}

const CLEAN_MAIN_RESPONSES: Readonly<Record<string, GitRunResult>> = {
  "symbolic-ref --quiet --short HEAD": ok("main\n"),
  "status --porcelain": ok(""),
  "fetch --no-tags origin main": ok(""),
  "rev-parse HEAD": ok("aaaa1111\n"),
  "rev-parse refs/remotes/origin/main": ok("bbbb2222\n"),
};

describe("syncMainRepoIfDue", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");

  test("throttles when last sync was within 30 minutes", async () => {
    let called = false;
    const recent = new Date(
      now.getTime() - MAIN_REPO_SYNC_INTERVAL_MS + 60_000,
    ).toISOString();
    const res = await syncMainRepoIfDue({
      repoDir: "/repo",
      lastSyncedAt: recent,
      now,
      runGit: () => {
        called = true;
        return Promise.resolve(ok());
      },
    });
    expect(res.status).toBe("throttled");
    expect(called).toBe(false);
  });

  test("fast-forwards clean main checkout behind origin/main", async () => {
    const calls: string[] = [];
    const res = await syncMainRepoIfDue({
      repoDir: "/repo",
      now,
      runGit: makeMockGit(
        {
          ...CLEAN_MAIN_RESPONSES,
          "merge-base --is-ancestor HEAD refs/remotes/origin/main": ok(""),
          "merge --ff-only refs/remotes/origin/main": ok(""),
        },
        calls,
      ),
    });
    expect(res.status).toBe("updated");
    expect(res.detail).toBe("aaaa1111..bbbb2222");
    expect(calls).toContain("merge --ff-only refs/remotes/origin/main");
  });

  test("skips dirty working tree and feature branches without fetching", async () => {
    const dirtyCalls: string[] = [];
    const dirty = await syncMainRepoIfDue({
      repoDir: "/repo",
      now,
      runGit: makeMockGit(
        {
          "symbolic-ref --quiet --short HEAD": ok("main\n"),
          "status --porcelain": ok(" M file.ts\n"),
        },
        dirtyCalls,
      ),
    });
    expect(dirty.status).toBe("skipped");
    expect(dirtyCalls).not.toContain("fetch --no-tags origin main");

    const branch = await syncMainRepoIfDue({
      repoDir: "/repo",
      now,
      runGit: makeMockGit({
        "symbolic-ref --quiet --short HEAD": ok("feat/other\n"),
      }),
    });
    expect(branch.status).toBe("skipped");
  });

  test("skips when local main has diverged from origin/main", async () => {
    const res = await syncMainRepoIfDue({
      repoDir: "/repo",
      now,
      runGit: makeMockGit({
        ...CLEAN_MAIN_RESPONSES,
        "merge-base --is-ancestor HEAD refs/remotes/origin/main":
          fail("not ancestor"),
      }),
    });
    expect(res.status).toBe("skipped");
  });

  test("skips without merging if branch changes while fetch is in flight", async () => {
    const calls: string[] = [];
    let fetched = false;
    const res = await syncMainRepoIfDue({
      repoDir: "/repo",
      now,
      runGit: (_cwd, args) => {
        const key = args.join(" ");
        calls.push(key);
        if (key === "symbolic-ref --quiet --short HEAD") {
          return Promise.resolve(ok(fetched ? "feat/switched\n" : "main\n"));
        }
        if (key === "status --porcelain") return Promise.resolve(ok(""));
        if (key === "fetch --no-tags origin main") {
          fetched = true;
          return Promise.resolve(ok(""));
        }
        return Promise.resolve(fail(`should not run after switch: ${key}`));
      },
    });
    expect(res.status).toBe("skipped");
    expect(calls).not.toContain("merge --ff-only refs/remotes/origin/main");
  });
});
