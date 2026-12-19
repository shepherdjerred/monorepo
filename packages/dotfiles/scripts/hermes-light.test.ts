import { describe, expect, test } from "vitest";
import path from "node:path";
import {
  DEFAULT_HERMES_LIGHT_REF,
  buildLightEnv,
  defaultPaths,
  parseCliArgs,
  selectPnpmArtifact,
  unpackedOutputDir,
  verifyInstallStamp,
} from "../bin/hermes_light_core.ts";

const dotfilesRoot = path.resolve(import.meta.dir, "..");
const windowsDotfilesRoot = path.resolve(
  dotfilesRoot,
  "..",
  "dotfiles-windows",
);

describe("hermes_light_core", () => {
  test("parses CLI arguments and defaults to pinned stable tag", () => {
    expect(parseCliArgs([])).toEqual({
      ref: DEFAULT_HERMES_LIGHT_REF,
      dryRun: false,
      skipFetch: false,
    });
    expect(
      parseCliArgs([
        "--ref",
        "v1.0.5",
        "--dry-run",
        "--skip-fetch",
        "--source",
        "/tmp/src",
        "--install-dir",
        "/tmp/out",
      ]),
    ).toEqual({
      ref: "v1.0.5",
      dryRun: true,
      skipFetch: true,
      sourceDir: "/tmp/src",
      installDir: "/tmp/out",
    });
    expect(() => parseCliArgs(["--unknown"])).toThrow("Unknown option");
    expect(() => parseCliArgs(["--ref"])).toThrow("--ref requires a value");
  });

  test("resolves platform-specific default source, pnpm, and install paths", () => {
    expect(defaultPaths("darwin", "/Users/jerred")).toEqual({
      sourceDir: "/Users/jerred/.cache/hermes-light-src",
      pnpmDir: "/Users/jerred/.cache/hermes-light-pnpm",
      installDir: "/Applications/Hermes Light.app",
    });
    expect(
      defaultPaths(
        "win32",
        String.raw`C:\Users\Jerred`,
        String.raw`C:\Users\Jerred\AppData\Local`,
      ),
    ).toEqual({
      sourceDir: String.raw`C:\Users\Jerred\AppData\Local\hermes-light-src`,
      pnpmDir: String.raw`C:\Users\Jerred\AppData\Local\hermes-light-pnpm`,
      installDir: String.raw`C:\Users\Jerred\AppData\Local\Programs\Hermes Light`,
    });
  });

  test("selects the pinned SHA-256 pnpm artifact for darwin-arm64 and win32-x64", () => {
    const sampleLock = {
      packages: {
        pnpm: {
          version: "12.15.0",
          artifacts: {
            "darwin-arm64": [
              {
                url: "https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-12.15.0.tgz",
                sha256: "a".repeat(64),
              },
            ],
            "win32-x64": [
              {
                url: "https://registry.npmjs.org/@pnpm/exe.win32-x64/-/exe.win32-x64-12.15.0.tgz",
                sha256: "b".repeat(64),
              },
            ],
          },
        },
      },
    };
    expect(selectPnpmArtifact(sampleLock, "darwin", "arm64")).toEqual({
      version: "12.15.0",
      url: "https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-12.15.0.tgz",
      sha256: "a".repeat(64),
      archiveMember: "package/pnpm",
      binaryName: "pnpm",
    });
    expect(selectPnpmArtifact(sampleLock, "win32", "x64")).toEqual({
      version: "12.15.0",
      url: "https://registry.npmjs.org/@pnpm/exe.win32-x64/-/exe.win32-x64-12.15.0.tgz",
      sha256: "b".repeat(64),
      archiveMember: "package/pnpm.exe",
      binaryName: "pnpm.exe",
    });
    expect(() => selectPnpmArtifact(sampleLock, "darwin", "x64")).toThrow(
      "No pnpm artifact in pm/lock.json for target darwin-x64",
    );
    expect(() => selectPnpmArtifact(null, "darwin", "arm64")).toThrow(
      "pm/lock.json must be a JSON object",
    );
    expect(() =>
      selectPnpmArtifact(
        {
          packages: {
            pnpm: {
              version: "12.15.0",
              artifacts: {
                "darwin-arm64": [{ url: "not-a-url", sha256: "a".repeat(64) }],
              },
            },
          },
        },
        "darwin",
        "arm64",
      ),
    ).toThrow("must be a valid URL");
    expect(() =>
      selectPnpmArtifact(
        {
          packages: {
            pnpm: {
              version: "12.15.0",
              artifacts: {
                "darwin-arm64": [
                  { url: "https://example.invalid/pnpm.tgz", sha256: "short" },
                ],
              },
            },
          },
        },
        "darwin",
        "arm64",
      ),
    ).toThrow("64-character lowercase hex sha256");
  });

  test("buildLightEnv strips signing credentials and forces light variant", () => {
    const env = buildLightEnv(
      {
        PATH: "/usr/bin",
        APPLE_API_KEY: "secret",
        CSC_LINK: "cert",
        AZURE_SIGN_ENDPOINT: "https://example.invalid",
        HOME: "/Users/jerred",
      },
      "/cache/pnpm",
      "darwin",
    );
    expect(env["HERMES_DESKTOP_VARIANT"]).toBe("light");
    expect(env["CSC_IDENTITY_AUTO_DISCOVERY"]).toBe("false");
    expect(env["PATH"]).toBe("/cache/pnpm:/usr/bin");
    expect(env["HOME"]).toBe("/Users/jerred");
    expect("APPLE_API_KEY" in env).toBe(false);
    expect("CSC_LINK" in env).toBe(false);
    expect("AZURE_SIGN_ENDPOINT" in env).toBe(false);
  });

  test("verifyInstallStamp accepts light payload and rejects bundled/bootstrap", () => {
    const valid = verifyInstallStamp({
      commit: "3158e0779add50282a6fa69e16e4eb2a26a9a623",
      builtAt: "2026-12-16T05:50:13.733Z",
      payload: "light",
      distribution: "desktop-app",
      updateMechanism: "electron-updater",
    });
    expect(valid.payload).toBe("light");
    expect(() =>
      verifyInstallStamp({
        commit: "3158e0779add50282a6fa69e16e4eb2a26a9a623",
        builtAt: "2026-12-16T05:50:13.733Z",
        payload: "bundled",
        distribution: "desktop-app",
        updateMechanism: "electron-updater",
      }),
    ).toThrow('Expected install-stamp.json payload "light"');
    expect(() =>
      verifyInstallStamp({
        commit: "",
        builtAt: "2026-12-16T05:50:13.733Z",
        payload: "light",
        distribution: "desktop-app",
        updateMechanism: "electron-updater",
      }),
    ).toThrow("must be a non-empty string");
  });

  test("resolves unpacked Electron release directories", () => {
    expect(unpackedOutputDir("/src", "darwin", "arm64")).toBe(
      "/src/apps/desktop/release/mac-arm64/Hermes Light.app",
    );
    expect(unpackedOutputDir(String.raw`C:\src`, "win32", "x64")).toBe(
      String.raw`C:\src\apps\desktop\release\win-unpacked`,
    );
  });
});

describe("dotfiles integration for Hermes Light and assistant-host", () => {
  test("Windows dotfiles link the shared installer and record Hermes Light", async () => {
    const symlinkTarget = await Bun.file(
      path.join(
        windowsDotfilesRoot,
        "bin",
        "symlink_install-hermes-light.ts.tmpl",
      ),
    ).text();
    expect(symlinkTarget).toContain("executable_install_hermes_light.ts");

    const cmdWrapper = await Bun.file(
      path.join(
        windowsDotfilesRoot,
        "dot_local",
        "bin",
        "install-hermes-light.cmd.tmpl",
      ),
    ).text();
    expect(cmdWrapper).toContain("executable_install_hermes_light.ts");

    const packagesYaml = await Bun.file(
      path.join(windowsDotfilesRoot, ".chezmoidata", "packages.yaml"),
    ).text();
    expect(packagesYaml).toContain("name: Hermes Light");
  });

  test("assistant-host dotfiles retire ChatGPT Dots and track Hermes LaunchAgents", async () => {
    const assistantYaml = await Bun.file(
      path.join(dotfilesRoot, ".chezmoidata", "assistant-host.yaml"),
    ).text();
    expect(assistantYaml).not.toContain("- chatgpt");
    expect(assistantYaml).toContain("- ffmpeg");
    expect(assistantYaml).toContain("- uv");

    const chezmoiRemove = await Bun.file(
      path.join(dotfilesRoot, ".chezmoiremove"),
    ).text();
    expect(chezmoiRemove).toContain(
      "Library/LaunchAgents/com.jerred.chatgpt.plist",
    );
    expect(chezmoiRemove).toContain(
      "Library/LaunchAgents/com.jerred.hermes-metrics-exporter.plist",
    );
    expect(chezmoiRemove).toContain(".hermes/scripts/export-metrics.py");

    const launchAgentHook = await Bun.file(
      path.join(dotfilesRoot, "run_onchange_after_launchagent.sh.tmpl"),
    ).text();
    expect(launchAgentHook).toContain("com.jerred.chrome-hermes");
    expect(launchAgentHook).toContain(
      'bootout "$GUI_DOMAIN/com.jerred.hermes-metrics-exporter"',
    );
    expect(launchAgentHook).not.toContain(
      "reload_agent com.jerred.hermes-metrics-exporter",
    );
    expect(launchAgentHook).toContain(
      'bootout "$GUI_DOMAIN/com.jerred.chatgpt"',
    );

    const spotlight = await Bun.file(
      path.join(dotfilesRoot, ".chezmoidata", "spotlight.yaml"),
    ).text();
    expect(spotlight).toContain("- .hermes");
  });
});
