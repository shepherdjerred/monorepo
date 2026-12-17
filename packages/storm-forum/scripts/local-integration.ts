import path from "node:path";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";

// Vendor source is an explicit local input, outside the public Docker build context.
const upload = Bun.argv[2];
const exportFlag = Bun.argv.indexOf("--export-styles");
const exportDirectory =
  exportFlag === -1 ? undefined : Bun.argv[exportFlag + 1];
if (
  exportFlag !== -1 &&
  (exportDirectory === undefined || exportDirectory.startsWith("--"))
) {
  throw new Error("--export-styles requires an output directory");
}
if (
  upload === undefined ||
  !(await Bun.file(path.resolve(upload, "src/XF.php")).exists())
) {
  throw new Error(
    "Usage: local-integration.ts <licensed XenForo upload directory>",
  );
}
const suffix = randomBytes(4).toString("hex");
const preview = Bun.argv.includes("--preview");
const keepOnFailure = Bun.argv.includes("--keep-on-failure");
let succeeded = false;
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
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
};
const run = async (args: string[]) => {
  const child = Bun.spawn(["docker", ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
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
    /^(?:DB_|ADMIN_|FORUM_URL|MAIL_SMTP_|TURNSTILE_|STORM_FORUM_MINECRAFT_LINK_TOKEN$)/.test(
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
    ...(preview ? ["-p", "127.0.0.1:18796:8080"] : []),
    "-v",
    "/app/forum",
    "-v",
    "/var/lib/storm-forum",
    "-v",
    `${path.resolve(upload)}:/private/upload:ro`,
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
  await run([
    "exec",
    app,
    "sh",
    "-c",
    "cp -R /private/upload/. /app/forum/ && cp /opt/storm-forum/runtime/config.php /app/forum/src/config.php && cp -R /opt/storm-forum/addon/Storm /app/forum/src/addons/Storm && mkdir -p /var/lib/storm-forum/internal_data /tmp/storm-forum",
  ]);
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
  process.stdout.write(await runNativePhp("/opt/storm-forum/test/portal.php"));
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
    // Build from tracked theme source against this disposable licensed installation.
    await run(["exec", app, "mkdir", "-p", "/app/forum/vendor"]);
    const themeBuildCommand = [
      "exec",
      "-w",
      "/app/forum",
      app,
      "php",
      "/opt/storm-forum/test/theme-build.php",
    ];
    const firstBuild = await run(themeBuildCommand);
    const exportStyles = async (prefix: string) => {
      if (exportDirectory === undefined) return;
      await mkdir(path.resolve(exportDirectory), { recursive: true });
      for (const mode of ["light", "dark"]) {
        await run([
          "cp",
          `${app}:/app/forum/vendor/flexile-storm-${mode}.zip`,
          path.resolve(exportDirectory, `${prefix}flexile-storm-${mode}.zip`),
        ]);
      }
    };
    await exportStyles("first-");
    const repeatBuild = await run(themeBuildCommand);
    await exportStyles("");
    if (firstBuild !== repeatBuild) {
      throw new Error(
        `Native style archives changed across repeated builds:\n${firstBuild}\n${repeatBuild}`,
      );
    }
    process.stdout.write(repeatBuild);
    process.stdout.write(
      await run([
        "exec",
        app,
        "bun",
        "/opt/storm-forum/test/release-installation.ts",
      ]),
    );
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/test/styles.php"),
    );
    process.stdout.write(
      await runNativePhp("/opt/storm-forum/runtime/recovery-verify.php"),
    );
    process.stdout.write(
      await run([
        "exec",
        "-w",
        "/app/forum",
        app,
        "php",
        "/opt/storm-forum/test/presentation.php",
      ]),
    );
  }
  process.stdout.write(
    await runNativePhp("/opt/storm-forum/test/announcement.php"),
  );
  if (preview) {
    await run([
      "exec",
      "-w",
      "/app/forum",
      app,
      "php",
      "/opt/storm-forum/test/preview.php",
    ]);
    await run(["exec", app, "mkdir", "-p", "/app/forum/styles/storm"]);
    for (const [source, target] of [
      ["../dist/minecraft.js", "styles/storm/minecraft.js"],
      ["../assets/analytics.js", "styles/storm/analytics.js"],
      ["../dist/keyboard.js", "styles/storm/keyboard.js"],
      ["../assets/pinterest.js", "styles/storm/pinterest.js"],
      ["../../storm-theme/assets/.", "styles/storm/"],
      ["../../storm-theme/dist/browser.js", "styles/storm/browser.js"],
      ["../../storm-theme/assets/brand/favicon.ico", "favicon.ico"],
      ["../../storm-theme/assets/brand/icon-180.png", "apple-touch-icon.png"],
    ] as const) {
      await run([
        "cp",
        source.endsWith("/.")
          ? `${path.resolve(import.meta.dirname, source)}/.`
          : path.resolve(import.meta.dirname, source),
        `${app}:/app/forum/${target}`,
      ]);
    }
    await run(["exec", app, "mkdir", "-p", "/app/forum/styles/storm/gameplay"]);
    await run([
      "cp",
      `${path.resolve(import.meta.dirname, "../assets/gameplay")}/.`,
      `${app}:/app/forum/styles/storm/gameplay/`,
    ]);
    await run(["exec", app, "mkdir", "-p", "/app/forum/data/storm-history"]);
    await run([
      "cp",
      `${path.resolve(import.meta.dirname, "../assets/history")}/.`,
      `${app}:/app/forum/data/storm-history/`,
    ]);
    await run([
      "exec",
      "-d",
      app,
      "php-fpm",
      "--fpm-config",
      "/opt/storm-forum/runtime/fpm.conf",
    ]);
    await run([
      "run",
      "-d",
      "--rm",
      "--name",
      web,
      "--network",
      `container:${app}`,
      "--volumes-from",
      app,
      "-v",
      `${path.resolve(import.meta.dirname, "../runtime/nginx.conf")}:/etc/nginx/nginx.conf:ro`,
      "--user",
      "1000:1000",
      "--entrypoint",
      "nginx",
      "nginx:1.31.6-alpine@sha256:df221db836e1754089190208cee7eeda94f233197056426eda74a43ab1abeac2",
      "-g",
      "daemon off;",
    ]);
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
    await new Promise<void>((done) => {
      process.once("SIGINT", done);
    });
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
  }
}
