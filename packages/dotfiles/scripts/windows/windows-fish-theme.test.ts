// Windows fish follows the Mac prompt. Theme color strings are copied from the
// macOS sync-theme script and must stay identical.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const windowsRoot = path.join(import.meta.dirname, "../../../dotfiles-windows");
const themeScript = path.join(
  import.meta.dirname,
  "../../bin/executable_sync-theme.sh.tmpl",
);
const fishTheme = path.join(
  windowsRoot,
  "private_dot_config/private_fish/conf.d/01-theme.fish",
);
const fishConfig = path.join(
  windowsRoot,
  "private_dot_config/private_fish/config.fish.tmpl",
);
const packages = path.join(windowsRoot, ".chezmoidata/packages.yaml");
const sync = path.join(windowsRoot, "run_onchange_sync-shell-config.ps1.tmpl");

const wingetIds = [
  "Starship.Starship",
  "Atuinsh.Atuin",
  "eza-community.eza",
  "sharkdp.bat",
  "sharkdp.fd",
  "sharkdp.vivid",
  "rsteube.Carapace",
  "Neovim.Neovim",
  "aristocratos.btop4win",
  "orf.gping",
  "noborus.ov",
  "junegunn.fzf",
];

test("Windows fish theme uses the Mac Catppuccin color strings", async () => {
  const mac = await Bun.file(themeScript).text();
  const fish = await Bun.file(fishTheme).text();
  const shared = [
    ...[...mac.matchAll(/--color=[^"]+/g)].map((match) => match[0]),
    ...[...mac.matchAll(/JQ_COLORS "([^"]+)"/g)].map((match) => match[1] ?? ""),
    ...[...mac.matchAll(/DFT_BACKGROUND (?:light|dark)/g)].map(
      (match) => match[0],
    ),
  ];

  expect(shared).toHaveLength(6);
  for (const value of shared) {
    expect(fish).toContain(value);
  }
  expect(mac).toContain("vivid generate catppuccin-latte");
  expect(mac).toContain("vivid generate catppuccin-mocha");
  expect(fish).toContain("vivid generate catppuccin-$flavor");
  expect(fish).toContain("cmd.exe //c mklink");
  expect(fish).not.toContain("ln -s");
  expect(fish).toContain("command_timeout = 2000");
  expect(fish).not.toMatch(/(?<!\/usr\/bin\/)\bcygpath\b/);
  expect(fish).toContain("/usr/bin/cygpath -w");
});

test("Windows fish starts the same prompt tools as the Mac", async () => {
  const config = await Bun.file(fishConfig).text();
  expect(config).toContain(
    "__windows_load_shell_init starship init fish --print-full-init",
  );
  expect(config).toContain(
    'source "$__fish_config_dir/windows-async-prompt.fish"',
  );
  expect(config).toContain("__windows_load_shell_init atuin init fish");
  expect(config).toContain("carapace _carapace | source");
  expect(config).toContain("abbr ls eza");
  expect(config).toContain("abbr cat bat");
  expect(config).toContain("abbr vim nvim");
  expect(config).toContain("abbr less ov");
  expect(config).toContain("abbr ping gping");
  expect(config).toContain("abbr top btop");
  expect(config).not.toContain("sudo btop");
  expect(config).toContain("/usr/bin/find");
  expect(config).toContain("RIPGREP_CONFIG_PATH");
  expect(config).not.toMatch(/(?<!\/usr\/bin\/)\bcygpath\b/);
  expect(config).toContain("/usr/bin/cygpath -u");
});

test("Windows package record installs the fish prompt tools", async () => {
  const yaml = await Bun.file(packages).text();
  for (const id of wingetIds) {
    expect(yaml).toContain(`- ${id}`);
  }
});

test("Windows shell sync copies the Mac configs and applies the theme", async () => {
  const source = await Bun.file(sync).text();
  expect(source).toContain('joinPath (dir .chezmoi.sourceDir) "dotfiles"');
  expect(source).toContain("create_starship.toml");
  expect(source).toContain("create_private_config.toml");
  expect(source).toContain("ripgreprc");
  expect(source).toContain("sha256sum");
  expect(source).toContain("01-theme.fish");
  expect(source).toContain(String.raw`'C:\msys64\usr\bin;'`);
});

test.skipIf(process.platform !== "win32")(
  "fish.exe --no-config runs 01-theme.fish including Muse sync without MSYS2 on PATH",
  async () => {
    const fishExe = String.raw`C:\msys64\usr\bin\fish.exe`;
    if (!(await Bun.file(fishExe).exists())) {
      return;
    }

    const root = await mkdtemp(path.join(tmpdir(), "fish-theme-no-msys-path-"));
    try {
      const homeDir = path.join(root, "home");
      const mockBin = path.join(root, "bin");
      const museDir = path.join(homeDir, ".config", "muse");
      const agentBin = path.join(homeDir, ".local", "share", "agent-bin");
      const starshipPath = path.join(homeDir, ".config", "starship.toml");
      const fishThemeCopyDir = path.join(homeDir, ".config", "fish", "conf.d");
      const museMarker = path.join(root, "muse-theme.txt");

      await Promise.all([
        mkdir(mockBin, { recursive: true }),
        mkdir(museDir, { recursive: true }),
        mkdir(agentBin, { recursive: true }),
        mkdir(fishThemeCopyDir, { recursive: true }),
      ]);

      await Bun.write(starshipPath, 'palette = "catppuccin_latte"\n');
      await Bun.write(path.join(museDir, "settings.json"), "{}\n");
      await Bun.write(
        path.join(agentBin, "sync-muse-theme.ps1"),
        `param([string]$Theme)\n[System.IO.File]::WriteAllText('${museMarker.replaceAll("'", "''")}', $Theme)\n`,
      );
      await Bun.write(
        path.join(fishThemeCopyDir, "01-theme.fish"),
        await Bun.file(fishTheme).text(),
      );

      // Stub vivid.exe without any C:\msys64\usr\bin on PATH.
      const vividCs = path.join(root, "Vivid.cs");
      const vividExe = path.join(mockBin, "vivid.exe");
      await Bun.write(
        vividCs,
        'class P { static void Main() { System.Console.WriteLine("rs=0:di=01;34"); } }\n',
      );
      const cscPath = path.join(
        Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
        "Microsoft.NET",
        "Framework64",
        "v4.0.30319",
        "csc.exe",
      );
      const compileVivid = Bun.spawnSync(
        [cscPath, "/nologo", `/out:${vividExe}`, vividCs],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(
        compileVivid.exitCode,
        new TextDecoder().decode(compileVivid.stderr),
      ).toBe(0);
      const realPwsh = Bun.which("pwsh.exe") ?? Bun.which("pwsh");
      if (realPwsh === null) {
        throw new Error("pwsh.exe not found in PATH");
      }
      const strippedPath = [
        mockBin,
        path.dirname(realPwsh),
        path.join(Bun.env["WINDIR"] ?? String.raw`C:\Windows`, "System32"),
      ].join(";");

      const homePosix = homeDir.replaceAll("\\", "/");
      const themePosix = path
        .join(fishThemeCopyDir, "01-theme.fish")
        .replaceAll("\\", "/");
      const result = Bun.spawnSync(
        [
          fishExe,
          "--no-config",
          "-c",
          `set -gx HOME ( /usr/bin/cygpath -u '${homePosix}' ); source ( /usr/bin/cygpath -u '${themePosix}' )`,
        ],
        {
          env: {
            ...Bun.env,
            MSYS2_PATH_TYPE: "inherit",
            PATH: strippedPath,
            Path: strippedPath,
          },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );

      expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
      const syncedTheme = await Bun.file(museMarker).text();
      expect(syncedTheme.trim()).toMatch(/^catppuccin-(latte|mocha)$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
