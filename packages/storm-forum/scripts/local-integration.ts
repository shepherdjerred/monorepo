import path from "node:path";
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { capture } from "./capture.ts";
import { readIntegrationOptions } from "./local-integration-options.ts";
import {
  accountSignInEnvironment,
  prepareAccountSignIn,
  runAccountSignInCases,
} from "./local-integration-account.ts";
import { checkStyles, preparePreview } from "./local-integration-preview.ts";
import { startWeb, untilInterrupted } from "./local-integration-web.ts";
import { upgradeInstalledForum } from "./local-integration-upgrade.ts";

const {
  upload,
  upgradeFrom,
  exportDirectory,
  preview,
  accountSignIn,
  keepOnFailure,
} = await readIntegrationOptions(Bun.argv);
const suffix = randomBytes(4).toString("hex");
const accountEnvironment: Record<string, string> = accountSignIn
  ? accountSignInEnvironment()
  : {};
let succeeded = false;
let scratch: string | undefined;
const network = `storm-forum-test-${suffix}`;
const db = `${network}-db`;
const app = `${network}-app`;
const web = `${network}-web`;
const env = {
  ...Bun.env,
  DB_HOST: db,
  DB_USER: "storm",
  DB_NAME: "storm",
  DB_PASSWORD: randomBytes(32).toString("hex"),
  MARIADB_ROOT_PASSWORD: randomBytes(32).toString("hex"),
  ADMIN_USERNAME: "StormLocalAdmin",
  ADMIN_EMAIL: "local@example.test",
  ADMIN_PASSWORD: randomBytes(32).toString("hex"),
  FORUM_URL: "http://127.0.0.1:18796",
  MAIL_SMTP_USERNAME: "local-test",
  MAIL_SMTP_PASSWORD: randomBytes(32).toString("hex"),
  STORM_FORUM_MINECRAFT_LINK_TOKEN: randomBytes(32).toString("base64url"),
  ...accountEnvironment,
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
};
const run = async (args: string[]) => {
  const { out, err, code } = await capture(["docker", ...args], env);
  if (
    code !== 0 ||
    /An exception occurred:|Fatal error:|An unexpected error occurred/.test(
      out + err,
    )
  ) {
    let diagnostics = out + err;
    for (const value of [
      env.DB_PASSWORD,
      env.MARIADB_ROOT_PASSWORD,
      env.ADMIN_PASSWORD,
      env.MAIL_SMTP_PASSWORD,
      env.STORM_FORUM_MINECRAFT_LINK_TOKEN,
      env.TURNSTILE_SECRET_KEY,
      ...Object.values(accountEnvironment),
    ]) {
      diagnostics = diagnostics.replaceAll(value, "<redacted>");
    }
    throw new Error(
      `Docker operation failed (${String(code)}): ${diagnostics}`,
    );
  }
  return out;
};
const runNativePhp = (script: string) =>
  run(["exec", "-w", "/app/forum", app, "php", script]);
await run(["network", "create", network]);
try {
  process.stdout.write(
    await run([
      "run",
      "--rm",
      "-v",
      `${path.resolve(import.meta.dirname, "..", "addon")}:/opt/storm-forum/addon:ro`,
      "-v",
      `${path.resolve(import.meta.dirname, "..", "config")}:/opt/storm-forum/config:ro`,
      "-v",
      `${path.resolve(import.meta.dirname, "..", "test")}:/opt/storm-forum/test:ro`,
      "--entrypoint",
      "php",
      "storm-forum:dev",
      "/opt/storm-forum/test/minecraft.php",
    ]),
  );
  process.stdout.write(
    await run([
      "run",
      "--rm",
      "--read-only",
      "--tmpfs",
      "/app/forum:uid=1000,gid=1000",
      "--tmpfs",
      "/var/lib/storm-forum:uid=1000,gid=1000",
      "--tmpfs",
      "/tmp:uid=1000,gid=1000",
      ...["runtime", "test"].flatMap((name) => [
        "-v",
        `${path.resolve(import.meta.dirname, "..", name)}:/opt/storm-forum/${name}:ro`,
      ]),
      "--entrypoint",
      "php",
      "storm-forum:dev",
      "/opt/storm-forum/test/assembly.php",
    ]),
  );
  // Pass environment names only, never credential values in process argv.
  const dbEnv = {
    ...env,
    MARIADB_USER: env.DB_USER,
    MARIADB_PASSWORD: env.DB_PASSWORD,
    MARIADB_DATABASE: env.DB_NAME,
  };
  const database = Bun.spawn(
    [
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      db,
      "--network",
      network,
      "--tmpfs",
      "/var/lib/mysql",
      "-e",
      "MARIADB_USER",
      "-e",
      "MARIADB_PASSWORD",
      "-e",
      "MARIADB_DATABASE",
      "-e",
      "MARIADB_ROOT_PASSWORD",
      "mariadb:12.3@sha256:627879448e584e4483ca080e2278c504e222324a745185b4e313a4e9a5ae3bba",
    ],
    { env: dbEnv, stdout: "ignore", stderr: "ignore", windowsHide: true },
  );
  if ((await database.exited) !== 0) {
    throw new Error("Disposable database startup failed");
  }
  const credentials = Object.keys(env).flatMap((k) =>
    /^(?:DB_|ADMIN_|FORUM_URL|MAIL_SMTP_|TURNSTILE_|STORM_FORUM_ACCOUNT_|FIXTURE_|STORM_FORUM_MINECRAFT_LINK_TOKEN$)/.test(
      k,
    )
      ? ["-e", k]
      : [],
  );
  await run([
    "run",
    "-d",
    "--rm",
    "--name",
    app,
    "--network",
    network,
    ...credentials,
    ...(preview || accountSignIn ? ["-p", "127.0.0.1:18796:8080"] : []),
    ...(accountSignIn ? ["-p", "127.0.0.1:18797:18797"] : []),
    "-v",
    "/app/forum",
    "-v",
    "/var/lib/storm-forum",
    "-v",
    `${path.resolve(upload)}:/private/upload:ro`,
    ...(upgradeFrom === undefined
      ? []
      : ["-v", `${path.resolve(upgradeFrom)}:/private/upgrade-from:ro`]),
    "-v",
    `${path.resolve(import.meta.dirname, "../../storm-theme")}:/opt/storm-theme:ro`,
    ...[
      "src",
      "config",
      "addon",
      "runtime",
      "styles",
      "themes",
      "scripts",
      "test",
      "assets",
      "package.json",
    ].flatMap((name) => [
      "-v",
      `${path.resolve(import.meta.dirname, "..", name)}:/opt/storm-forum/${name}:ro`,
    ]),
    "--entrypoint",
    "sh",
    "storm-forum:dev",
    "-c",
    "sleep infinity",
  ]);
  // Finish copying the licensed fixture before any installer reads its autoloader.
  const assemble = (source: string) =>
    run([
      "exec",
      app,
      "sh",
      "-c",
      `find /app/forum -mindepth 1 -delete && cp -R ${source}/. /app/forum/ && cp /opt/storm-forum/runtime/config.php /app/forum/src/config.php && cp -R /opt/storm-forum/addon/Storm /app/forum/src/addons/Storm && mkdir -p /var/lib/storm-forum/internal_data /tmp/storm-forum`,
    ]);
  await assemble(
    upgradeFrom === undefined ? "/private/upload" : "/private/upgrade-from",
  );
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    const probe = Bun.spawn(
      [
        "docker",
        "exec",
        db,
        "healthcheck.sh",
        "--connect",
        "--innodb_initialized",
      ],
      { stdout: "ignore", stderr: "ignore", windowsHide: true },
    );
    if ((await probe.exited) === 0) {
      ready = true;
      break;
    }
    await Bun.sleep(500);
  }
  if (!ready) {
    throw new Error(
      `Disposable database did not become ready:\n${await run(["logs", db])}`,
    );
  }
  process.stdout.write("Installing XenForo in disposable containers...\n");
  await run([
    "exec",
    "-w",
    "/app/forum",
    app,
    "php",
    "/opt/storm-forum/runtime/install.php",
  ]);
  await run([
    "exec",
    "-w",
    "/app/forum",
    app,
    "php",
    "cmd.php",
    "xf:addon-install",
    "Storm/Forum",
    "-n",
  ]);
  if (upgradeFrom !== undefined) {
    await upgradeInstalledForum(
      () => assemble("/private/upload"),
      runNativePhp,
    );
  }
  await run([
    "exec",
    "-w",
    "/app/forum",
    app,
    "php",
    "cmd.php",
    "storm:configure",
    "--stage",
    "beta",
  ]);
  await run([
    "exec",
    "-w",
    "/app/forum",
    app,
    "php",
    "cmd.php",
    "xf:run-jobs",
    "--max-execution-time",
    "50",
  ]);
  if (accountSignIn) {
    await prepareAccountSignIn(run, app);
    scratch = await startWeb(run, { app, web, accountSignIn });
    await runAccountSignInCases(run, app);
  } else {
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/integration.php"),
    );
    process.stdout.write(
      await run([
        "exec",
        app,
        "bun",
        "/opt/storm-forum/test/release-preflight.ts",
      ]),
    );
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/portal.php"),
    );
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/minecraft-endpoint.php"),
    );
    process.stdout.write(
      await run([
        "exec",
        "-w",
        "/app/forum",
        app,
        "php",
        "/opt/storm-forum/test/history.php",
      ]),
    );
    await run([
      "exec",
      "-d",
      app,
      "bun",
      "/opt/storm-forum/test/smtp-fixture.ts",
    ]);
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/accounts.php"),
    );
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/minecraft-link.php"),
    );
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/recovery-step.php"),
    );
    process.stdout.write(
      await run([
        "exec",
        "-w",
        "/app/forum",
        app,
        "php",
        "/opt/storm-forum/test/mail.php",
      ]),
    );
    if (exportDirectory !== undefined || preview) {
      await checkStyles(run, app, exportDirectory);
    }
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/announcement.php"),
    );
    if (preview) {
      await preparePreview(run, app);
      await startWeb(run, { app, web, accountSignIn });
      process.stdout.write(
        await run([
          "exec",
          app,
          "bun",
          "/opt/storm-forum/test/minecraft-link-http.ts",
        ]),
      );
      process.stdout.write(
        `Local Flexile portal preview: http://127.0.0.1:18796 · application container ${app} · Ctrl-C cleans up.\n`,
      );
    }
  }
  if (preview) {
    await untilInterrupted();
  }
  succeeded = true;
} finally {
  if (!succeeded && keepOnFailure) {
    process.stdout.write(
      `Disposable fixture retained for diagnosis: ${app}, ${db}, ${network}. Remove these exact containers and network after verification.\n`,
    );
  } else {
    for (const container of [web, app, db]) {
      const cleanup = Bun.spawn(["docker", "rm", "-f", "-v", container], {
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
      await cleanup.exited;
    }
    await run(["network", "rm", network]);
    if (scratch !== undefined) await rm(scratch, { recursive: true });
  }
}
