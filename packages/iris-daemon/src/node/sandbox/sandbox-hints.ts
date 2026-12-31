import type { ExecResult } from "#src/node/exec-process.ts";

const DENIED = /operation not permitted|\bEPERM\b/iu;
const TMP_PATH = /(?:^|[\s"'`:=(])(?:\/private)?\/tmp\//u;

/** One line telling the model what to do instead, so it doesn't retry blindly. */
export function explainSandboxDenial(
  result: Pick<ExecResult, "exitCode" | "stdout" | "stderr">,
): string | null {
  if (result.exitCode === 0 || !DENIED.test(result.stderr)) return null;
  if (result.stderr.includes("/dev/fd/")) {
    return "[iris: <(...) does not work in the sandbox. Write to a file in $TMPDIR first.]";
  }
  if (TMP_PATH.test(result.stderr)) {
    return "[iris: the sandbox blocks /tmp. Use $IRIS_SCRATCH for files you keep or $TMPDIR for temporary ones.]";
  }
  return "[iris: the sandbox blocked this. Commands can write to $IRIS_SCRATCH, the workspace and $TMPDIR, and read Documents, Downloads, Desktop, git and ~/.iris. They can't start apps or background jobs. For anything else, use its own tool.]";
}
