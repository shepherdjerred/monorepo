import type { ExecResult } from "#src/node/exec-process.ts";

const DENIED = /operation not permitted|\bEPERM\b/iu;
/** Programs hide the proxy's own explanation when it refuses a tunnel. */
const TUNNEL_REFUSED =
  /CONNECT tunnel failed, response 403|Tunnel connection failed: 403|Proxy refused to open a tunnel: 403/iu;
const TMP_PATH = /(?:^|[\s"'`:=(])(?:\/private)?\/tmp\//u;

/** One line telling the model what to do instead, so it doesn't retry blindly. */
export function explainSandboxDenial(
  result: Pick<ExecResult, "exitCode" | "stdout" | "stderr">,
): string | null {
  if (result.exitCode !== 0 && TUNNEL_REFUSED.test(result.stderr)) {
    return '[iris: the sandbox blocked that address. The public internet is open; the tailnet, the home network and this Mac are not. Use the service\'s own tool. If a homelab site has none, ask with iris-approve and {"site": "<host>"}, then retry.]';
  }
  if (result.exitCode === 0 || !DENIED.test(result.stderr)) return null;
  if (result.stderr.includes("/dev/fd/")) {
    return "[iris: <(...) does not work in the sandbox. Write to a file in $TMPDIR first.]";
  }
  if (TMP_PATH.test(result.stderr)) {
    return "[iris: the sandbox blocks /tmp. Use $IRIS_SCRATCH for files you keep or $TMPDIR for temporary ones.]";
  }
  return "[iris: the sandbox blocked this. Commands can write to $IRIS_SCRATCH, the workspace and $TMPDIR, and read Documents, Downloads, Desktop, git and ~/.iris. They can't start apps or background jobs. For anything else, use its own tool.]";
}
