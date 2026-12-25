import { expect, test } from "vitest";
import { loadRenovateConfig, root } from "./checks/deps/renovate-config.ts";

test("tracks workstation theme and Fisher source pins consistently", async () => {
  const { customManagers: managers } = await loadRenovateConfig();
  const installers = await Promise.all(
    ["packages/dotfiles/install.sh", "packages/dotfiles/install_macos.sh"].map(
      (file) => Bun.file(`${root}/${file}`).text(),
    ),
  );
  const plugins = await Bun.file(
    `${root}/packages/dotfiles/private_dot_config/private_fish/fish_plugins`,
  ).text();
  for (const [description, variable] of [
    ["Catppuccin bat theme source", "CATPPUCCIN_BAT_COMMIT"],
    ["Fisher bootstrap commit", "FISHER_COMMIT"],
  ] as const) {
    const manager = managers.find((item) =>
      item.description.includes(description),
    );
    expect(manager).toBeDefined();
    const pattern = manager?.matchStrings[0];
    if (pattern === undefined)
      throw new Error(`Missing manager: ${description}`);
    const regex = new RegExp(pattern, "u");
    const digests = installers.map(
      (source) => regex.exec(source)?.groups?.["currentDigest"],
    );
    expect(digests[0]).toMatch(/^[a-f0-9]{40}$/u);
    expect(digests[1]).toBe(digests[0]);
    if (variable === "FISHER_COMMIT") {
      if (digests[0] === undefined) throw new Error("Fisher digest missing");
      expect(plugins).toContain(`jorgebucaran/fisher@${digests[0]}`);
    }
  }
  const fishManagers = managers.filter((item) =>
    item.description.includes("Fisher plugins whose default branch"),
  );
  expect(fishManagers).toHaveLength(2);
  const matches = fishManagers.flatMap((item) => [
    ...plugins.matchAll(
      new RegExp(item.matchStrings[0]!.replace("(?m)", ""), "gmu"),
    ),
  ]);
  expect(matches).toHaveLength(6);
  expect(matches.map((match) => match.groups?.["depName"])).toContain(
    "jorgebucaran/fisher",
  );
  const sublime = managers.find((item) =>
    item.description.includes("Sublime Text theme"),
  );
  const source = await Bun.file(
    `${root}/packages/dotfiles/run_once_after_install-sublime-package-control.sh.tmpl`,
  ).text();
  expect(
    new RegExp(sublime!.matchStrings[0]!, "u").exec(source)?.groups?.[
      "currentDigest"
    ],
  ).toMatch(/^[a-f0-9]{40}$/u);
});

test("tracks the Mac CI, Windows Fish and maintenance pod pins", async () => {
  const { customManagers: managers } = await loadRenovateConfig();
  const extract = async (file: string) => {
    const source = await Bun.file(`${root}/${file}`).text();
    return managers
      .filter((manager) => manager.managerFilePatterns.includes(file))
      .flatMap((manager) =>
        manager.matchStrings.flatMap((expression) => [
          ...source.matchAll(new RegExp(expression.replace("(?m)", ""), "gmu")),
        ]),
      )
      .map((match) => match.groups);
  };

  expect(await extract("packages/homelab/mac-ci/bootstrap.sh")).toEqual([
    { currentDigest: expect.stringMatching(/^[a-f0-9]{40}$/u) },
  ]);
  const windows = await extract(
    "packages/dotfiles-windows/private_dot_config/private_fish/fish_plugins",
  );
  const unix = await extract(
    "packages/dotfiles/private_dot_config/private_fish/fish_plugins",
  );
  const names = (pins: typeof windows) =>
    pins
      .map((groups) => String(groups?.["depName"]))
      .toSorted((left, right) => left.localeCompare(right));
  expect(names(windows)).toEqual(names(unix));
  const bootstrap = await extract("packages/dotfiles-windows/install.ps1");
  expect(bootstrap).toEqual([
    {
      currentDigest: windows.find(
        (groups) => groups?.["depName"] === "jorgebucaran/fisher",
      )?.["currentDigest"],
    },
  ]);
  expect(await extract("packages/homelab/src/talos/pods/shell.yaml")).toEqual([
    {
      currentValue: expect.stringMatching(/^\d{8}$/u),
      currentDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    },
  ]);
});
