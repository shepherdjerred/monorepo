import path from "node:path";
import { mkdir } from "node:fs/promises";
import type { Docker } from "./local-integration-account.ts";

/** Builds the style archives twice, checks they match, and installs them. */
export async function checkStyles(
  run: Docker,
  app: string,
  exportDirectory: string | undefined,
) {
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
    await run([
      "exec",
      "-w",
      "/app/forum",
      app,
      "php",
      "/opt/storm-forum/test/styles.php",
    ]),
  );
  process.stdout.write(
    await run([
      "exec",
      "-w",
      "/app/forum",
      app,
      "php",
      "/opt/storm-forum/runtime/recovery-verify.php",
    ]),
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

/** Adds the content and assets the release image would serve. */
export async function preparePreview(run: Docker, app: string) {
  await run([
    "exec",
    "-w",
    "/app/forum",
    app,
    "php",
    "/opt/storm-forum/test/preview.php",
  ]);
  await run(["exec", app, "mkdir", "-p", "/app/forum/styles/storm/gameplay"]);
  for (const [source, target] of [
    ["../dist/minecraft.js", "styles/storm/minecraft.js"],
    ["../assets/analytics.js", "styles/storm/analytics.js"],
    ["../dist/keyboard.js", "styles/storm/keyboard.js"],
    ["../dist/errors.js", "styles/storm/errors.js"],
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
}
