/** The daemon tries to break out of its own sandbox when it starts. */
export async function requireSandboxOk(
  host: string,
  port: string,
  run: (
    cmd: readonly string[],
    options: { readonly stdin: string },
  ) => Promise<string>,
): Promise<void> {
  const health = await run(["ssh", "-o", "BatchMode=yes", host, "bash", "-s"], {
    stdin: `set -euo pipefail
for _ in $(seq 1 60); do
  health="$(curl -fsS http://127.0.0.1:${port}/healthz)"
  case "$health" in *'"sandbox":"checking"'*) sleep 1 ;; *) break ;; esac
done
printf '%s' "$health"
`,
  });
  if (!health.includes('"sandbox":"ok"')) {
    throw new Error(
      `The sandbox check did not pass, so Iris's shell tools are off. See the daemon log on ${host}. ${health}`,
    );
  }
}
