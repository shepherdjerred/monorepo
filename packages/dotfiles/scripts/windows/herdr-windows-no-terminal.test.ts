import path from "node:path";
import { expect, test } from "vitest";

const modsDir = path.join(
  import.meta.dirname,
  "../../private_dot_config/herdr-app/mods",
);

function listModJsFiles(): string[] {
  return [...new Bun.Glob("**/*.js").scanSync({ cwd: modsDir })]
    .map((file) => file.replaceAll("\\", "/"))
    .toSorted();
}

test("Herdr mods never launch background Windows processes with Start-Process -WindowStyle Hidden", async () => {
  const offenders: string[] = [];
  for (const file of listModJsFiles()) {
    const content = await Bun.file(path.join(modsDir, file)).text();
    if (/Start-Process\b[^\n]*-WindowStyle\s+Hidden/iu.test(content)) {
      offenders.push(file);
    }
  }
  expect(offenders).toEqual([]);
});

test("Herdr mods set CreateNoWindow and UseShellExecute = $false on ProcessStartInfo launches", async () => {
  const files = listModJsFiles();
  const checked: string[] = [];
  for (const file of files) {
    const content = await Bun.file(path.join(modsDir, file)).text();
    if (!content.includes("ProcessStartInfo")) continue;
    checked.push(file);
    expect(content, file).toContain("UseShellExecute = $false");
    expect(content, file).toContain("CreateNoWindow = $true");
  }
  expect(checked).toEqual(
    expect.arrayContaining(["my-spaces/main.js", "my-takeover/main.js"]),
  );
  const worktree = await Bun.file(
    path.join(modsDir, "my-worktree/worker.js"),
  ).text();
  expect(worktree).toContain("detached: true");
  expect(worktree).toContain("windowsHide: true");
});

test("Herdr mods pass windowsHide: true on any inline Bun.spawn / Bun.spawnSync snippet", async () => {
  const offenders: string[] = [];
  for (const file of listModJsFiles()) {
    const content = await Bun.file(path.join(modsDir, file)).text();
    const matches = content.matchAll(/Bun\.spawn(?:Sync)?\([^;]*\)/gu);
    for (const match of matches) {
      if (!match[0].includes("windowsHide: true")) {
        offenders.push(`${file}: ${match[0].slice(0, 80)}`);
      }
    }
  }
  expect(offenders).toEqual([]);
});
