// Windows fish follows the Mac prompt. Theme color strings are copied from the
// macOS sync-theme script and must stay identical.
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
});

test("Windows fish starts the same prompt tools as the Mac", async () => {
  const config = await Bun.file(fishConfig).text();
  expect(config).toContain("starship init fish | source");
  expect(config).toContain("atuin init fish | source");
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
});
