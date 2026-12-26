import { describe, expect, test } from "vitest";
import path from "node:path";

const script = path.resolve(
  import.meta.dir,
  "../../dot_local/share/agent-rm-guard.ts",
);

type Overrides = { permission_mode?: string; tool_name?: string };

function run(command: string, overrides: Overrides = {}): string {
  const result = Bun.spawnSync([process.execPath, script], {
    env: { ...Bun.env, HOME: "/Users/me", USERPROFILE: "/Users/me" },
    stdin: new TextEncoder().encode(
      JSON.stringify({
        permission_mode: "bypassPermissions",
        tool_name: "Bash",
        cwd: "/Users/me/git/repo",
        tool_input: { command },
        ...overrides,
      }),
    ),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return new TextDecoder().decode(result.stdout);
}

// The two reported prompts: zsh-only syntax, and an rm inside `bash -c`.
const zshLoop = String.raw`cd /Users/me/repo; F=$(git diff --name-only a HEAD -- packages/toolkit | grep '\.ts$' | sed 's#packages/toolkit/##'); echo "$F"; for f in ${"$"}{(f)F}; do ls ${"$"}{f%.ts}*.test.ts test/**/$(basename ${"$"}{f%.ts})*.test.ts 2>errors.log; done; bun run typecheck 2>&1 | tail -2`;
const dockerScript = String.raw`export MSYS_NO_PATHCONV=1; B=/ws/packages/scout-for-lol/packages/backend
docker exec ci bash -c "cd /ws && rm -f $B/at-creation.ts && git fetch -q /s.bundle tmp 2>&1|tail -3
ls /lake/prod/*/ | sed -n 1,6p
cd $B; grep -n '\"test' package.json"`;

describe("agent-rm-guard", () => {
  test.each([
    zshLoop,
    dockerScript,
    "rm -rf build node_modules",
    "rm -rf /tmp/scratch/out 2>errors.log",
    "rm -rf ./dist/*",
    'D=$(mktemp -d); rm -rf "$D"',
    'D=$(mktemp -d); H=$D/home; rm -rf "$H/mods/$m"',
    'rm -rf "$(git rev-parse --show-toplevel)/dist"',
    'rm -rf "${DIR:?}"/*',
    'W=/tmp/work; rm "$W/$t/packages/media/demo.ts"',
    'rm -f "$f"',
    'rm -rf "$HOME/git/repo/dist"',
    "docker run --rm -v /:/host alpine ls",
    "rm -f /s.bundle",
    "echo done # nothing removed",
  ])("allows %s", (command) => {
    expect(JSON.parse(run(command))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    });
  });

  test.each([
    "rm -rf /",
    "rm -rf /*",
    "rm -rf ~",
    "rm -fr ~/",
    "rm -rf ~/*",
    'rm -rf "$HOME"',
    "rm -rf ${HOME}/",
    "rm -r -f /Users/me",
    "rm --recursive /etc",
    "rm -rf /usr/*",
    "rm -rf .",
    "rm -rf ../..",
    "rm -rf *",
    "rm -rf /Users/me/git",
    "rm -rf /Users/me/git/repo",
    'rm -rf "$DIR"/*',
    'rm -rf "$TMPDIR/mnt"',
    'rm -rf "$HOME/$X"',
    'rm -rf "$HOME/$(cat name.txt)"',
    'rm -rf "$(pwd)"/*',
    'rm -rf "$(pwd)/.."',
    'rm -rf "/Users/$X"',
    'D=$(pwd); rm -rf "$D"',
    "D=~; rm -rf $D",
    'rm -rf "$(cat target.txt)"',
    "rm -rf `pwd`",
    "bash -c 'rm -rf ~'",
    String.raw`bash -c "rm -rf \"$1\"/*" _ x`,
    "(cd x; rm -rf ~)",
    "/bin/rm -rf ~",
    String.raw`\rm -rf ~`,
    "rm -rf build ~",
    "rm -rf {build,~}",
    "rm -rf \\\n  ~",
    "rm -rf -- /",
    "rm -rf /c/Users/me",
    String.raw`rm -rf "C:\Users"`,
    "rm -rf C:/",
    "find . | xargs rm -rf",
    "rm -f ok.txt; rm -rf ~",
  ])("denies %s with a rewrite hint", (command) => {
    const { decision } = JSON.parse(run(command)).hookSpecificOutput;
    expect(decision.behavior).toBe("deny");
    expect(decision.message).toContain("Continue without asking the user");
  });

  test("answers long hostile commands well inside the hook timeout", () => {
    const started = performance.now();
    run(
      `rm -rf ${"*".repeat(20_000)}x ${"{,".repeat(5000)} \${${"a".repeat(20_000)}`,
    );
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("answers only shell prompts in bypass mode", () => {
    for (const mode of ["default", "plan", "auto", "acceptEdits"]) {
      expect(run("ls", { permission_mode: mode })).toBe("");
    }
    expect(run("ls", { tool_name: "ExitPlanMode" })).toBe("");
    expect(run("ls", { tool_name: "Monitor" })).toContain("allow");
  });
});
