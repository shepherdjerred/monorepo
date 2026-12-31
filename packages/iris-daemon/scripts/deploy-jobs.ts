import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  buildLaunchAgentPlist,
  parsePort443ServingIris,
} from "./launch-agents.ts";
import {
  buildAndSignAppleDataApp,
  IRIS_APPLE_DATA_APP_NAME,
  IRIS_DAEMON_APP_NAME,
  packageAndSignDaemonApp,
  resolveSigningIdentity,
  signStandaloneBinary,
  writeBunEntitlements,
} from "./sign-macos.ts";
import { syncMcRuntime } from "./sync-mc-runtime.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

const REMOTE_HOST = Bun.env["IRIS_DEPLOY_HOST"] ?? "jobs";
const REMOTE_PORT = Bun.env["IRIS_DEPLOY_PORT"] ?? "8443";
const REMOTE_KVM_PORT = Bun.env["IRIS_KVM_PROXY_PORT"] ?? "8444";
const REMOTE_BACKUP_PORT = Bun.env["IRIS_BACKUP_PORT"] ?? "8446";
const REMOTE_VAULT_PORT = Bun.env["IRIS_VAULT_PORT"] ?? "8445";
const REMOTE_KVM_TARGET =
  Bun.env["IRIS_KVM_TARGET_URL"] ?? "https://kvm-jobs.tailnet-1a49.ts.net";
const REMOTE_KVM_EMBED =
  Bun.env["IRIS_KVM_EMBED_URL"] ??
  `https://jobs.tailnet-1a49.ts.net:${REMOTE_KVM_PORT}`;
const REMOTE_VAULT_URL =
  Bun.env["IRIS_VAULT_URL"] ??
  `https://jobs.tailnet-1a49.ts.net:${REMOTE_VAULT_PORT}`;
const REMOTE_PUBLIC_HOST =
  Bun.env["IRIS_PUBLIC_HOST"] ?? "jobs.tailnet-1a49.ts.net";
const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const DAEMON_DIR = path.join(REPO_ROOT, "packages", "iris-daemon");
const WEB_DIR = path.join(REPO_ROOT, "packages", "iris-web");
const BROWSER_DIR = path.join(REPO_ROOT, "packages", "browser");
const TOOLKIT_DIR = path.join(REPO_ROOT, "packages", "toolkit");

async function runOrThrow(
  cmd: readonly string[],
  options: { readonly cwd?: string; readonly stdin?: string } = {},
): Promise<string> {
  const res = await spawnAndCapture(cmd, {
    cwd: options.cwd ?? REPO_ROOT,
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
  });
  if (res.exitCode !== 0) {
    throw new Error(
      `Command failed (${String(res.exitCode)}): ${cmd.join(" ")}\n${res.stderr || res.stdout}`,
    );
  }
  return res.stdout;
}

async function sha256File(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return createHash("sha256").update(buf).digest("hex");
}

async function resolveRemoteHome(): Promise<string> {
  const fromEnv = Bun.env["IRIS_REMOTE_HOME"]?.trim();
  if (fromEnv !== undefined && fromEnv !== "") {
    return fromEnv.replace(/\/+$/u, "");
  }
  const stdout = await runOrThrow(
    ["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"],
    { stdin: 'printf %s "$HOME"\n' },
  );
  const resolved = stdout.trim().replace(/\/+$/u, "");
  if (resolved === "" || !resolved.startsWith("/")) {
    throw new Error(
      `Could not resolve remote home directory on ${REMOTE_HOST}`,
    );
  }
  return resolved;
}

async function syncBrowserAndToolkit(remoteHome: string): Promise<void> {
  process.stderr.write("2/5 Building browser, toolkit + mc daemon...\n");
  await runOrThrow(["bun", "run", "build"], { cwd: BROWSER_DIR });
  await runOrThrow(["bun", "run", "build"], { cwd: TOOLKIT_DIR });

  await runOrThrow(["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"], {
    stdin:
      "set -euo pipefail\nmkdir -p ~/.iris/app/browser-runtime/packages/browser/dist ~/.iris/app/browser-runtime/packages/browser/src/server ~/.toolkit/browser\n",
  });
  await runOrThrow([
    "rsync",
    "-az",
    "--delete",
    `${path.join(BROWSER_DIR, "dist")}/`,
    `${REMOTE_HOST}:~/.iris/app/browser-runtime/packages/browser/dist/`,
  ]);
  await runOrThrow([
    "rsync",
    "-az",
    path.join(BROWSER_DIR, "extensions.json"),
    `${REMOTE_HOST}:~/.iris/app/browser-runtime/packages/browser/extensions.json`,
  ]);

  const browserSetup = [
    "set -euo pipefail",
    "cp ~/.iris/app/browser-runtime/packages/browser/dist/daemon-entry.js ~/.iris/app/browser-runtime/packages/browser/src/server/daemon-entry.ts",
    'if [ -d "$HOME/git/monorepo/packages/browser/node_modules" ]; then',
    '  ln -sfn "$HOME/git/monorepo/packages/browser/node_modules" ~/.iris/app/browser-runtime/packages/browser/node_modules',
    "fi",
    "cat > ~/.toolkit/browser/runtime.json <<'JSON'",
    JSON.stringify({
      repoRoot: `${remoteHome}/.iris/app/browser-runtime`,
      updatedAt: "deployed-by-iris",
    }),
    "JSON",
    "if [ -S ~/.toolkit/browser/daemon.sock ] && [ -x ~/.iris/app/toolkit ]; then ~/.iris/app/toolkit browser daemon stop; fi",
  ].join("\n");
  await runOrThrow(["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"], {
    stdin: `${browserSetup}\n`,
  });
}

async function isPort443ServingIris(): Promise<boolean> {
  const res = await spawnAndCapture(
    ["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"],
    {
      cwd: REPO_ROOT,
      stdin:
        'export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/Tailscale.app/Contents/MacOS:$PATH"\ntailscale serve status --json\n',
    },
  );
  if (res.exitCode !== 0) return false;
  return parsePort443ServingIris(res.stdout, REMOTE_PUBLIC_HOST, REMOTE_PORT);
}

async function reportVaultUpgradeStatus(
  localVaultBin: string,
  port443Ready: boolean,
  remoteHome: string,
): Promise<void> {
  if (!port443Ready) {
    process.stderr.write(
      `\n[ACTION REQUIRED — Point Tailscale Serve :443 at Iris on ${REMOTE_HOST} (root required because :8445 uses a unix socket)]\n` +
        `  ssh -t ${REMOTE_HOST} "sudo /opt/homebrew/bin/tailscale serve --bg --https=443 http://127.0.0.1:${REMOTE_PORT}"\n`,
    );
  }
  const localSha = await sha256File(localVaultBin);
  const remoteCheck = await runOrThrow(
    ["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"],
    {
      stdin:
        "if [ -x /usr/local/libexec/iris-vault ]; then shasum -a 256 /usr/local/libexec/iris-vault | awk '{print $1}'; else echo MISSING; fi\n",
    },
  );
  const remoteSha = remoteCheck.trim();
  if (remoteSha === "MISSING") {
    process.stderr.write(
      `\n[ACTION REQUIRED — One-time root iris-vault install on ${REMOTE_HOST}]\n` +
        `  ssh -t ${REMOTE_HOST} "sudo bash ${remoteHome}/.iris/app/install-iris-vault.sh"\n\n`,
    );
  } else if (remoteSha === localSha) {
    process.stderr.write(
      `iris-vault root binary already up to date (${localSha.slice(0, 12)}).\n`,
    );
  } else {
    process.stderr.write(
      `\n[ACTION REQUIRED — SHA-256-pinned iris-vault upgrade on ${REMOTE_HOST}]\n` +
        `  ssh -t ${REMOTE_HOST} "sudo /usr/local/libexec/iris-vault-upgrade ${localSha}"\n\n`,
    );
  }
}

const SIGNED_CLI_NAMES = [
  "iris-cred",
  "iris-send",
  "iris-ask",
  "iris-proxy",
  "iris-heartbeat",
  "iris-obsidian",
  "iris-sync-apps",
  "iris-vault-req",
] as const;

async function signAllArtifacts(): Promise<{
  readonly daemonAppDir: string;
  readonly appleDataAppDir: string;
}> {
  const identity = await resolveSigningIdentity();
  const daemonDist = path.join(DAEMON_DIR, "dist");
  const entitlementsPath = await writeBunEntitlements(daemonDist);
  process.stderr.write(
    `Signing ${IRIS_DAEMON_APP_NAME}, ${IRIS_APPLE_DATA_APP_NAME} & helper CLIs with ${identity}...\n`,
  );
  const daemonAppDir = await packageAndSignDaemonApp({
    daemonBinaryPath: path.join(daemonDist, "iris-daemon"),
    distDir: daemonDist,
    identity,
    entitlementsPath,
  });
  const appleDataAppDir = await buildAndSignAppleDataApp({
    appleDataSourceDir: path.join(DAEMON_DIR, "apple-data"),
    distDir: daemonDist,
    identity,
  });
  for (const name of SIGNED_CLI_NAMES) {
    await signStandaloneBinary({
      binaryPath: path.join(daemonDist, "bin", name),
      identifier: `com.jerred.iris.${name}`,
      identity,
      entitlementsPath,
    });
  }
  await signStandaloneBinary({
    binaryPath: path.join(TOOLKIT_DIR, "dist", "toolkit"),
    identifier: "com.jerred.iris.toolkit",
    identity,
    entitlementsPath,
  });
  return { daemonAppDir, appleDataAppDir };
}

async function syncStaticAssets(): Promise<void> {
  await runOrThrow([
    "rsync",
    "-az",
    "--delete",
    `${path.join(DAEMON_DIR, "personal-data")}/`,
    `${REMOTE_HOST}:~/.iris/app/personal-data/`,
  ]);
  await runOrThrow([
    "rsync",
    "-az",
    "--delete",
    `${path.join(DAEMON_DIR, "assets", "skills")}/`,
    `${REMOTE_HOST}:~/.iris/app/skills/`,
  ]);
  await runOrThrow([
    "rsync",
    "-az",
    "--ignore-existing",
    path.join(DAEMON_DIR, "assets", "prompts", "SOUL.md"),
    `${REMOTE_HOST}:~/.iris/SOUL.md`,
  ]);
}

async function main(): Promise<void> {
  const remoteHome = await resolveRemoteHome();
  process.stderr.write("1/5 Building iris-daemon, iris-vault + CLIs...\n");
  await runOrThrow(["bun", "run", "build"], { cwd: DAEMON_DIR });
  await syncBrowserAndToolkit(remoteHome);
  await syncMcRuntime(REPO_ROOT, REMOTE_HOST, runOrThrow);
  const { daemonAppDir, appleDataAppDir } = await signAllArtifacts();

  const hasWeb = await Bun.file(path.join(WEB_DIR, "package.json")).exists();
  if (hasWeb) {
    process.stderr.write("3/5 Building iris-web...\n");
    await runOrThrow(["bun", "run", "build"], { cwd: WEB_DIR });
  }

  process.stderr.write(
    `4/5 Syncing signed artifacts, AppleData.app, CLIs & skills to ${REMOTE_HOST}:~/.iris...\n`,
  );
  await runOrThrow(["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"], {
    stdin:
      "set -euo pipefail\nmkdir -p ~/.iris/app/bin ~/.iris/app/web ~/.iris/app/personal-data ~/.iris/app/skills ~/.iris/skills ~/.iris/run ~/.iris/secrets\nchmod 700 ~/.iris/secrets\nrm -f ~/.iris/app/iris-daemon\n",
  });
  await runOrThrow([
    "rsync",
    "-az",
    "--delete",
    `${daemonAppDir}/`,
    `${REMOTE_HOST}:~/.iris/app/${IRIS_DAEMON_APP_NAME}/`,
  ]);
  await runOrThrow([
    "rsync",
    "-az",
    "--delete",
    `${appleDataAppDir}/`,
    `${REMOTE_HOST}:~/.iris/app/${IRIS_APPLE_DATA_APP_NAME}/`,
  ]);
  await syncStaticAssets();
  await runOrThrow([
    "rsync",
    "-az",
    path.join(TOOLKIT_DIR, "dist", "toolkit"),
    `${REMOTE_HOST}:~/.iris/app/toolkit`,
  ]);
  await runOrThrow([
    "rsync",
    "-az",
    path.join(DAEMON_DIR, "dist", "bin", "iris-vault"),
    `${REMOTE_HOST}:~/.iris/app/iris-vault.staged`,
  ]);
  await runOrThrow([
    "rsync",
    "-az",
    path.join(DAEMON_DIR, "scripts", "install-iris-vault.sh"),
    `${REMOTE_HOST}:~/.iris/app/install-iris-vault.sh`,
  ]);
  await runOrThrow([
    "rsync",
    "-az",
    "--delete",
    "--exclude=iris-vault",
    "--exclude=iris-vault-sync",
    `${path.join(DAEMON_DIR, "dist", "bin")}/`,
    `${REMOTE_HOST}:~/.iris/app/bin/`,
  ]);
  if (hasWeb) {
    await runOrThrow([
      "rsync",
      "-az",
      "--delete",
      `${path.join(WEB_DIR, "dist")}/`,
      `${REMOTE_HOST}:~/.iris/app/web/`,
    ]);
  }

  const port443Ready = await isPort443ServingIris();
  const resolvedPublicUrl =
    Bun.env["IRIS_PUBLIC_URL"] ??
    (port443Ready
      ? `https://${REMOTE_PUBLIC_HOST}`
      : `https://${REMOTE_PUBLIC_HOST}:${REMOTE_PORT}`);
  const plistContent = buildLaunchAgentPlist({
    remoteHome,
    remotePort: REMOTE_PORT,
    remotePublicUrl: resolvedPublicUrl,
    remoteKvmTarget: REMOTE_KVM_TARGET,
    remoteKvmPort: REMOTE_KVM_PORT,
    remoteKvmEmbed: REMOTE_KVM_EMBED,
    remoteVaultUrl: REMOTE_VAULT_URL,
    operatorLogins: Bun.env["IRIS_OPERATOR_LOGINS"],
  });
  const installScript = [
    "set -euo pipefail",
    'export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/Tailscale.app/Contents/MacOS:$PATH"',
    "cat > ~/Library/LaunchAgents/com.jerred.iris.plist <<'PLIST'",
    plistContent.trim(),
    "PLIST",
    'cat > ~/.iris/app/bin/iris-vault <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-vault-req" "$@"\nSH',
    'cat > ~/.iris/app/bin/iris-browser <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" browser "$@"\nSH',
    'cat > ~/.iris/app/bin/facet <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" facet "$@"\nSH',
    'cat > ~/.iris/app/bin/ha <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" ha "$@"\nSH',
    'cat > ~/.iris/app/bin/mc <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" mc "$@"\nSH',
    'cat > ~/.iris/app/bin/discord <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" discord "$@"\nSH',
    'cat > ~/.iris/app/bin/storm-forum <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" storm-forum "$@"\nSH',
    'cat > ~/.iris/app/bin/monarch <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" monarch "$@"\nSH',
    'cat > ~/.iris/app/bin/media <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" media "$@"\nSH',
    'cat > ~/.iris/app/bin/feeds <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" feeds "$@"\nSH',
    'cat > ~/.iris/app/bin/msgs <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" msgs "$@"\nSH',
    'cat > ~/.iris/app/bin/mail <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" mail "$@"\nSH',
    'cat > ~/.iris/app/bin/cal <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" cal "$@"\nSH',
    'cat > ~/.iris/app/bin/contacts <<\'SH\'\n#!/bin/sh\nexec "${0%/*}/iris-proxy" contacts "$@"\nSH',
    `cat > ~/.iris/app/bin/toolkit <<'SH'\n#!/bin/sh\nif [ "\${1:-}" = "browser" ] || [ "\${1:-}" = "tracker" ] || [ "\${1:-}" = "ha" ] || [ "\${1:-}" = "monarch" ] || [ "\${1:-}" = "mc" ] || [ "\${1:-}" = "discord" ] || [ "\${1:-}" = "storm-forum" ]; then\n  tool="$1"\n  shift\n  exec "\${0%/*}/iris-proxy" "$tool" "$@"\nfi\nexec "${remoteHome}/.iris/app/toolkit" "$@"\nSH`,
    "chmod +x ~/.iris/app/install-iris-vault.sh ~/.iris/app/personal-data/msgs ~/.iris/app/personal-data/mail ~/.iris/app/personal-data/cal ~/.iris/app/personal-data/contacts ~/.iris/app/personal-data/facet ~/.iris/app/bin/iris-vault ~/.iris/app/bin/iris-browser ~/.iris/app/bin/facet ~/.iris/app/bin/ha ~/.iris/app/bin/mc ~/.iris/app/bin/discord ~/.iris/app/bin/storm-forum ~/.iris/app/bin/monarch ~/.iris/app/bin/media ~/.iris/app/bin/feeds ~/.iris/app/bin/msgs ~/.iris/app/bin/mail ~/.iris/app/bin/cal ~/.iris/app/bin/contacts ~/.iris/app/bin/toolkit",
    'UID_NUM="$(id -u)"',
    'if launchctl print "gui/${UID_NUM}/com.jerred.iris" >/dev/null 2>&1; then',
    '  launchctl bootout "gui/${UID_NUM}/com.jerred.iris"',
    "  for _ in 1 2 3 4 5 6 7 8 9 10; do",
    '    if ! launchctl print "gui/${UID_NUM}/com.jerred.iris" >/dev/null 2>&1; then break; fi',
    "    sleep 0.2",
    "  done",
    "fi",
    'launchctl bootstrap "gui/${UID_NUM}" ~/Library/LaunchAgents/com.jerred.iris.plist',
    'launchctl kickstart -k "gui/${UID_NUM}/com.jerred.iris"',
    `tailscale serve --bg --https=443 http://127.0.0.1:${REMOTE_PORT}`,
    `tailscale serve --bg --https=${REMOTE_PORT} http://127.0.0.1:${REMOTE_PORT}`,
    `tailscale serve --bg --https=${REMOTE_KVM_PORT} http://127.0.0.1:${REMOTE_KVM_PORT}`,
    `tailscale serve --bg --https=${REMOTE_BACKUP_PORT} http://127.0.0.1:${REMOTE_BACKUP_PORT}`,
  ].join("\n");

  process.stderr.write(
    `5/5 Reloading com.jerred.iris LaunchAgent & Tailscale Serve :443/:${REMOTE_PORT}/:${REMOTE_KVM_PORT}...\n`,
  );
  await runOrThrow(["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"], {
    stdin: `${installScript}\n`,
  });

  await Bun.sleep(1000);
  const health = await runOrThrow(
    ["ssh", "-o", "BatchMode=yes", REMOTE_HOST, "bash", "-s"],
    {
      stdin: `set -euo pipefail\ncurl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:${REMOTE_PORT}/healthz\n`,
    },
  );
  if (!health.includes('"ok":true')) {
    throw new Error(`Unexpected /healthz response: ${health}`);
  }
  process.stderr.write(`Deployed cleanly: ${health}\n`);
  const port443After = await isPort443ServingIris();
  await reportVaultUpgradeStatus(
    path.join(DAEMON_DIR, "dist", "bin", "iris-vault"),
    port443After,
    remoteHome,
  );
}

await main();
