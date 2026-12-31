/**
 * Issues the mc-harness kubeconfig for the Iris host and installs it over SSH.
 * Run by an operator whose kubeconfig can create ServiceAccount tokens; the
 * token goes from the API server to the host's file and is never printed.
 *
 *   bun run --cwd packages/iris-daemon issue:mc-kubeconfig [--days 30]
 */
import { parseArgs } from "node:util";
import { MC_KUBECONFIG_FILE } from "#src/node/gates/mc-host-env.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";
import {
  clusterCaArgs,
  createTokenArgs,
  MC_SERVICE_ACCOUNT_USER,
  parseTokenDays,
  renderMcKubeconfig,
  TokenRequestSchema,
} from "./mc-kubeconfig.ts";

const { values } = parseArgs({
  options: { days: { type: "string" }, context: { type: "string" } },
  strict: true,
});
const context = values.context ?? "admin@torvalds";
const host = Bun.env["IRIS_DEPLOY_HOST"] ?? "jobs";

/** Fails with stderr only: stdout may hold the token. */
async function run(cmd: readonly string[], stdin?: string): Promise<string> {
  const result = await spawnAndCapture(
    cmd,
    stdin === undefined ? {} : { stdin },
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `${cmd[0] ?? ""} failed (${String(result.exitCode)}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

const ca = await run(clusterCaArgs(context));
const { token, expirationTimestamp } = TokenRequestSchema.parse(
  JSON.parse(await run(createTokenArgs(context, parseTokenDays(values.days)))),
).status;

const file = `$HOME/.iris/secrets/${MC_KUBECONFIG_FILE}`;
const ssh = ["ssh", "-o", "BatchMode=yes", host];
// The login shell may be fish, so each remote script names its own shell.
await run(
  [
    ...ssh,
    `sh -c 'umask 077 && mkdir -p "$HOME/.iris/secrets" && cat > "${file}.new" && mv "${file}.new" "${file}"'`,
  ],
  renderMcKubeconfig({ ca, token }),
);
const username = await run(
  [...ssh, "sh", "-s"],
  `PATH="/opt/homebrew/bin:$PATH" kubectl --kubeconfig "${file}" auth whoami -o 'jsonpath={.status.userInfo.username}'\n`,
);
if (username.trim() !== MC_SERVICE_ACCOUNT_USER) {
  throw new Error(
    `${host} authenticated as ${username.trim()}, not ${MC_SERVICE_ACCOUNT_USER}`,
  );
}
process.stdout.write(
  `Installed ~/.iris/secrets/${MC_KUBECONFIG_FILE} on ${host} as ${username.trim()}; the token expires ${expirationTimestamp}.\n`,
);
