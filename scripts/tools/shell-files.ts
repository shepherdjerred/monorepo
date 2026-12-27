/** Shared shell selection rules for coverage, submit, formatting and lint. */
import {
  fileTypeOf,
  isShellStartupFile,
  needsShebang,
} from "./quality-ratchet-files.ts";

export function isShellcheckCandidate(path: string): boolean {
  return !(
    path.includes("/archive/") ||
    path.includes("wasm-src/") ||
    path.includes("/Pods/") ||
    path.includes("/target/")
  );
}

/**
 * A POSIX-family shebang shellcheck can read (`sh`, `bash`, `dash`, `ksh`).
 * zsh and fish scripts are not shellcheck's to lint.
 */
export function isShellcheckShebang(firstLine: string): boolean {
  return /^#!\s*(?:\S*\/)?(?:env\s+(?:-\S+\s+)*)?(?:ba|da|k)?sh(?:\s|$)/u.test(
    firstLine,
  );
}

/** True when the path is named like a shell script shellcheck should read. */
export function isShellcheckNamed(path: string): boolean {
  return (
    isShellcheckCandidate(path) &&
    (path.endsWith(".sh") ||
      path.startsWith(
        "packages/dotfiles/dot_local/share/agent-bin/executable_",
      ))
  );
}

/**
 * True when only the shebang can say whether the file is shell: an extensionless
 * tracked file outside `sandbox/` and the vendored trees.
 */
export function isShellcheckShebangCandidate(path: string): boolean {
  return (
    !path.startsWith("sandbox/") &&
    isShellcheckCandidate(path) &&
    needsShebang(path)
  );
}

/** Third-party agent skills are copied verbatim, so no formatter rewrites them. */
const VENDORED = "packages/dotfiles/dot_agents/skills/";

export function isFirstPartyShellFile(file: string): boolean {
  return !file.startsWith("sandbox/") && !file.startsWith(VENDORED);
}

/**
 * True when shfmt formats the file: what shellcheck lints, plus the shell
 * startup files, which carry neither an extension nor a shebang. chezmoi
 * `.tmpl` files are Go templates until rendered, so they are not here.
 */
export function isShfmtTarget(file: string, firstLine?: string): boolean {
  return (
    isFirstPartyShellFile(file) &&
    (isShellcheckNamed(file) ||
      isShellStartupFile(file) ||
      (isShellcheckShebangCandidate(file) &&
        firstLine !== undefined &&
        isShellcheckShebang(firstLine)))
  );
}

/** True when fish_indent formats the file: `*.fish` or a fish shebang. */
export function isFishIndentTarget(file: string, firstLine?: string): boolean {
  return isFirstPartyShellFile(file) && fileTypeOf(file, firstLine) === "fish";
}
