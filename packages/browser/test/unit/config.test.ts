import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSubprocessEnv,
  loadChromiumEnvConfig,
  loadClusterBootstrapConfig,
  loadClusterTokens,
  loadDaemonEnvConfig,
  loadSetupEnvConfig,
  readDisplayEnv,
  readProcessEnv,
  setDisplayEnv,
} from "#config";
import {
  resolveBrowserDirectory,
  resolveBrowserPaths,
} from "#protocol/paths.ts";

describe("typed browser config", () => {
  it("reads process env and builds subprocess env with overrides", () => {
    expect(readProcessEnv()).toBeTypeOf("object");
    const built = buildSubprocessEnv(
      { PLAYWRIGHT_SKIP_BROWSER_GC: "1", OVERRIDE: "new" },
      { KEEP: "yes", OVERRIDE: "old", UNSET: undefined },
    );
    expect(built).toEqual({
      KEEP: "yes",
      OVERRIDE: "new",
      PLAYWRIGHT_SKIP_BROWSER_GC: "1",
    });
  });

  it("reads and updates DISPLAY env", () => {
    expect(readDisplayEnv({})).toBeNull();
    expect(readDisplayEnv({ DISPLAY: ":99" })).toBe(":99");

    const previous = readDisplayEnv();
    try {
      setDisplayEnv(":77");
      expect(readDisplayEnv()).toBe(":77");
    } finally {
      if (previous === null) {
        delete Bun.env["DISPLAY"];
      } else {
        setDisplayEnv(previous);
      }
    }
  });

  it("parses chromium env config with trimming and sandbox flag", () => {
    expect(loadChromiumEnvConfig({})).toEqual({
      executablePath: undefined,
      playwrightBrowsersPath: undefined,
      localAppData: undefined,
      noSandbox: false,
    });
    expect(
      loadChromiumEnvConfig({
        BROWSER_EXECUTABLE_PATH: "  /usr/bin/chrome  ",
        PLAYWRIGHT_BROWSERS_PATH: "/cache/pw",
        LOCALAPPDATA: String.raw`C:\AppData\Local`,
        BROWSER_NO_SANDBOX: "1",
      }),
    ).toEqual({
      executablePath: "/usr/bin/chrome",
      playwrightBrowsersPath: "/cache/pw",
      localAppData: String.raw`C:\AppData\Local`,
      noSandbox: true,
    });
    expect(
      loadChromiumEnvConfig({
        BROWSER_EXECUTABLE_PATH: "   ",
        PLAYWRIGHT_BROWSERS_PATH: "",
        LOCALAPPDATA: "",
        BROWSER_NO_SANDBOX: "0",
      }),
    ).toEqual({
      executablePath: undefined,
      playwrightBrowsersPath: undefined,
      localAppData: undefined,
      noSandbox: false,
    });
  });

  it("loads cluster bearer tokens for all configured scopes", () => {
    const tokens = loadClusterTokens({
      BROWSER_TOKEN_STREAMBOT: " tok-stream ",
      BROWSER_TOKEN_TEMPORAL: "tok-temporal",
      BROWSER_TOKEN_MEDIA: "",
      BROWSER_TOKEN_BAZARR: "   ",
      BROWSER_TOKEN_HUB: "tok-hub",
      BROWSER_TOKEN_DEVICE: "tok-device",
      BROWSER_TOKEN_LOCAL: "tok-local",
    });
    expect(Object.fromEntries(tokens)).toEqual({
      "tok-stream": "streambot",
      "tok-temporal": "temporal",
      "tok-hub": "hub",
      "tok-device": "device",
      "tok-local": "local",
    });
  });

  it("loads cluster bootstrap config defaults, overrides, and rejects invalid ports", () => {
    expect(
      loadClusterBootstrapConfig({
        defaultManifestPath: "/repo/extensions.json",
        env: {},
      }),
    ).toEqual({
      port: 7490,
      bind: "0.0.0.0",
      dataDir: "/data",
      extensionsDir: "/opt/browser-extensions",
      browsersDir: "/ms-playwright",
      manifestPath: "/repo/extensions.json",
      flagsDisabled: false,
      environment: "production",
      hostName: "cluster-browser",
    });

    expect(
      loadClusterBootstrapConfig({
        defaultManifestPath: "/repo/extensions.json",
        env: {
          PORT: "8080",
          BROWSER_BIND: "127.0.0.1",
          BROWSER_DATA_DIR: "/tmp/data",
          BROWSER_EXTENSIONS_DIR: "/tmp/ext",
          BROWSER_BINARIES_DIR: "/tmp/bin",
          BROWSER_EXTENSIONS_MANIFEST: "/tmp/manifest.json",
          FEATURE_FLAGS_MODE: "disabled",
          ENVIRONMENT: "staging",
          BROWSER_HOST_NAME: "custom-host",
        },
      }),
    ).toEqual({
      port: 8080,
      bind: "127.0.0.1",
      dataDir: "/tmp/data",
      extensionsDir: "/tmp/ext",
      browsersDir: "/tmp/bin",
      manifestPath: "/tmp/manifest.json",
      flagsDisabled: true,
      environment: "staging",
      hostName: "custom-host",
    });

    expect(
      loadClusterBootstrapConfig({
        defaultManifestPath: "/repo/extensions.json",
        env: { HOST: "10.0.0.1", BROWSER_BIND: "127.0.0.1" },
      }).bind,
    ).toBe("10.0.0.1");

    expect(() =>
      loadClusterBootstrapConfig({
        defaultManifestPath: "/repo/extensions.json",
        env: { PORT: "0" },
      }),
    ).toThrow("Invalid PORT: 0");

    expect(() =>
      loadClusterBootstrapConfig({
        defaultManifestPath: "/repo/extensions.json",
        env: { PORT: "70000" },
      }),
    ).toThrow("Invalid PORT: 70000");

    expect(() =>
      loadClusterBootstrapConfig({
        defaultManifestPath: "/repo/extensions.json",
        env: { PORT: "abc" },
      }),
    ).toThrow("Invalid PORT: abc");
  });

  it("loads daemon env config with fallback IDPI mode", () => {
    expect(loadDaemonEnvConfig({})).toEqual({
      hubUrl: undefined,
      deviceToken: undefined,
      daemonTtlRaw: undefined,
      idpiMode: "untrusted-external",
    });

    expect(
      loadDaemonEnvConfig({
        BROWSER_HUB_URL: " https://hub.example.test ",
        BROWSER_DEVICE_TOKEN: " secret-tok ",
        TOOLKIT_BROWSER_DAEMON_TTL: " 30m ",
        BROWSER_IDPI_MODE: "strict-all",
      }),
    ).toEqual({
      hubUrl: "https://hub.example.test",
      deviceToken: "secret-tok",
      daemonTtlRaw: "30m",
      idpiMode: "strict-all",
    });

    expect(
      loadDaemonEnvConfig({
        BROWSER_HUB_URL: "   ",
        BROWSER_IDPI_MODE: "not-a-valid-mode",
      }),
    ).toEqual({
      hubUrl: undefined,
      deviceToken: undefined,
      daemonTtlRaw: undefined,
      idpiMode: "untrusted-external",
    });
  });

  it("loads setup env config", () => {
    expect(loadSetupEnvConfig({})).toEqual({
      antiCaptchaApiKey: undefined,
      requireAntiCaptchaKey: false,
    });
    expect(
      loadSetupEnvConfig({
        ANTI_CAPTCHA_API_KEY: "key-123",
        BROWSER_REQUIRE_ANTI_CAPTCHA: "1",
      }),
    ).toEqual({
      antiCaptchaApiKey: "key-123",
      requireAntiCaptchaKey: true,
    });
  });
});

describe("browser protocol paths", () => {
  it("resolves default and overridden browser directories and derived paths", () => {
    const homeDir = path.resolve("/tmp/browser-home-test");
    expect(resolveBrowserDirectory({}, homeDir)).toBe(
      path.join(homeDir, ".toolkit", "browser"),
    );

    const overrideDir = path.resolve("/tmp/custom-browser-dir");
    const paths = resolveBrowserPaths(
      { TOOLKIT_BROWSER_DIRECTORY: `  ${overrideDir}  ` },
      homeDir,
    );
    expect(paths).toEqual({
      rootDir: overrideDir,
      socketPath: path.join(overrideDir, "daemon.sock"),
      statePath: path.join(overrideDir, "state.json"),
      startLockPath: `${path.join(overrideDir, "daemon.sock")}.lock`,
      logsDir: path.join(overrideDir, "logs"),
      profilesDir: path.join(overrideDir, "profiles"),
      extensionsDir: path.join(overrideDir, "extensions"),
      browsersDir: path.join(overrideDir, "browsers"),
      recordingsDir: path.join(overrideDir, "recordings"),
      reportsDir: path.join(overrideDir, "reports"),
      runtimeHintPath: path.join(overrideDir, "runtime.json"),
    });
  });

  it("rejects relative or filesystem-root browser directories", () => {
    const homeDir = path.resolve("/tmp/browser-home-test");
    expect(() =>
      resolveBrowserDirectory(
        { TOOLKIT_BROWSER_DIRECTORY: "relative/path" },
        homeDir,
      ),
    ).toThrow();
    expect(() =>
      resolveBrowserDirectory(
        { TOOLKIT_BROWSER_DIRECTORY: path.parse(homeDir).root },
        homeDir,
      ),
    ).toThrow();
  });
});
