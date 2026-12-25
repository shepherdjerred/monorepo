import path from "node:path";

import { runAllowExit } from "../lib/run.ts";
import { readFirstLine, trackedExistingFiles } from "../lib/tracked-files.ts";
import {
  fileTypeOf,
  isShellStartupFile,
  needsShebang,
} from "./quality-ratchet-files.ts";
import {
  isShellcheckNamed,
  isShellcheckShebang,
  isShellcheckShebangCandidate,
  trackedShellScripts,
} from "./shellcheck.ts";

/**
 * Passing printer flags also stops shfmt reading EditorConfig files, and it has
 * no inline ignore comment, so no region of a script can opt out.
 */
const SHFMT = ["shfmt", "-i", "2", "-ci", "-bn", "-d"];

/**
 * fish_indent through `fish` itself: the standalone release CI installs is one
 * binary, with fish_indent as a builtin.
 */
const FISH_INDENT = [
  "fish",
  "--no-config",
  "-c",
  "fish_indent --check -- $argv",
];

/** Third-party agent skills are copied verbatim, so no formatter rewrites them. */
const VENDORED = "packages/dotfiles/dot_agents/skills/";

function isFirstParty(file: string): boolean {
  return !file.startsWith("sandbox/") && !file.startsWith(VENDORED);
}

/**
 * True when shfmt formats the file: what shellcheck lints, plus the shell
 * startup files, which carry neither an extension nor a shebang. chezmoi
 * `.tmpl` files are Go templates until rendered, so they are not here.
 */
export function isShfmtTarget(file: string, firstLine?: string): boolean {
  return (
    isFirstParty(file) &&
    (isShellcheckNamed(file) ||
      isShellStartupFile(file) ||
      (isShellcheckShebangCandidate(file) &&
        firstLine !== undefined &&
        isShellcheckShebang(firstLine)))
  );
}

/** True when fish_indent formats the file: `*.fish` or a fish shebang. */
export function isFishIndentTarget(file: string, firstLine?: string): boolean {
  return isFirstParty(file) && fileTypeOf(file, firstLine) === "fish";
}

export type FormatTargets = {
  readonly shell: readonly string[];
  /** zsh startup files, which only their name says are zsh. */
  readonly zsh: readonly string[];
  readonly fish: readonly string[];
};

function isZshStartupFile(file: string): boolean {
  const name = path.basename(file).replace(/^private_/u, "");
  return isShellStartupFile(file) && name.startsWith("dot_z");
}

export async function formatTargets(
  tracked: readonly string[],
): Promise<FormatTargets> {
  const scripts = await trackedShellScripts(tracked);
  const startup = tracked.filter((file) => isShellStartupFile(file));
  // An empty file has nothing to format, and chezmoi reads an empty source as
  // "remove the target", so adding the newline shfmt wants would change that.
  const shell = [...new Set([...scripts, ...startup])]
    .filter((file) => isFirstParty(file) && Bun.file(file).size > 0)
    .toSorted();
  const fish = await Promise.all(
    tracked.map(async (file) => {
      const firstLine = needsShebang(file)
        ? await readFirstLine(file)
        : undefined;
      return isFishIndentTarget(file, firstLine) ? [file] : [];
    }),
  );
  return {
    shell: shell.filter((file) => !isZshStartupFile(file)),
    zsh: shell.filter((file) => isZshStartupFile(file)),
    fish: fish.flat().toSorted(),
  };
}

/**
 * Check every tracked shell and fish file, and report all failing formatters at
 * once. A formatter that is not installed fails the check.
 */
export async function checkShellFormat(
  tracked?: readonly string[],
): Promise<void> {
  const { shell, zsh, fish } = await formatTargets(
    tracked ?? (await trackedExistingFiles()),
  );
  // Non-vacuity guard: this repository ships both, so an empty list means the
  // discovery rules broke, not that there is nothing to check.
  if (shell.length === 0 || fish.length === 0) {
    throw new Error(
      `shfmt: found ${shell.length.toString()} shell and ${fish.length.toString()} fish files; the discovery rules are broken`,
    );
  }
  const commands = [
    [...SHFMT, ...shell],
    ...(zsh.length === 0 ? [] : [[...SHFMT, "-ln", "zsh", ...zsh]]),
    [...FISH_INDENT, ...fish],
  ];
  const failures: string[] = [];
  for (const command of commands) {
    // Captured so the error carries the diff or file names, not the file list
    // the command was given. A formatter that cannot be started throws here.
    const { exitCode, stdout, stderr } = await runAllowExit(command, {
      capture: true,
      echoCapturedStdout: false,
    });
    if (exitCode !== 0) {
      failures.push(
        `${command[0] ?? ""} exited ${exitCode.toString()}\n${stdout}${stderr}`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      [
        "shfmt: shell or fish files are not formatted.",
        "Fix with `shfmt -i 2 -ci -bn -w <file>` or `fish_indent -w <file>`.",
        ...failures,
      ].join("\n"),
    );
  }
}

if (import.meta.main) {
  await checkShellFormat();
}
