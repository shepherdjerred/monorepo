import path from "node:path";
import { expect, test } from "vitest";

const dotfilesRoot = path.resolve(import.meta.dir, "../..");
const windowsRoot = path.resolve(dotfilesRoot, "../dotfiles-windows");
const unixAwsConfigPath = path.join(
  dotfilesRoot,
  "private_dot_aws/config.tmpl",
);
const windowsAwsConfigPath = path.join(
  windowsRoot,
  "private_dot_aws/config.tmpl",
);
const windowsPlainAwsConfigPath = path.join(
  windowsRoot,
  "private_dot_aws/config",
);
const windowsAwsCredentialsPath = path.join(
  windowsRoot,
  "private_dot_aws/private_credentials.tmpl",
);

const windowsProfiles = ["seaweedfs", "agent-share"];

function parseIniSections(content: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith("{{-")) {
      continue;
    }
    const headerMatch = /^\[(.+)\]$/.exec(line);
    if (headerMatch?.[1] !== undefined) {
      const name = headerMatch[1].trim();
      current = new Map<string, string>();
      sections.set(name, current);
      continue;
    }
    const equalsIndex = line.indexOf("=");
    if (current !== undefined && equalsIndex > 0) {
      const key = line.slice(0, equalsIndex).trim();
      const value = line.slice(equalsIndex + 1).trim();
      current.set(key, value);
    }
  }

  return sections;
}

test("Windows AWS config template matches dotfiles endpoints and regions", async () => {
  expect(await Bun.file(windowsPlainAwsConfigPath).exists()).toBe(false);
  expect(await Bun.file(windowsAwsCredentialsPath).exists()).toBe(false);

  const [unixConfigText, windowsConfigText] = await Promise.all([
    Bun.file(unixAwsConfigPath).text(),
    Bun.file(windowsAwsConfigPath).text(),
  ]);

  const unixSections = parseIniSections(unixConfigText);
  const windowsSections = parseIniSections(windowsConfigText);

  expect([...windowsSections.keys()]).toEqual(
    windowsProfiles.map((profile) => `profile ${profile}`),
  );

  for (const profile of windowsProfiles) {
    const unixProfile = unixSections.get(`profile ${profile}`);
    const windowsProfile = windowsSections.get(`profile ${profile}`);
    expect(
      unixProfile,
      `missing [profile ${profile}] in dotfiles`,
    ).toBeDefined();
    expect(
      windowsProfile,
      `missing [profile ${profile}] in dotfiles-windows`,
    ).toBeDefined();
    expect(windowsProfile?.get("endpoint_url")).toBe(
      unixProfile?.get("endpoint_url"),
    );
    expect(windowsProfile?.get("region")).toBe(unixProfile?.get("region"));
    expect(windowsProfile?.get("credential_process")).toBe(
      `"{{ joinPath .chezmoi.homeDir ".local" "bin" "toolkit.exe" }}" aws credential ${profile}`,
    );
  }
});

test.skipIf(process.platform !== "win32")(
  "chezmoi renders Windows AWS config template with Windows toolkit.exe path",
  async () => {
    const template = await Bun.file(windowsAwsConfigPath).text();
    const result = Bun.spawnSync(
      ["chezmoi", "--source", windowsRoot, "execute-template"],
      {
        stdin: new TextEncoder().encode(template),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
    const rendered = new TextDecoder().decode(result.stdout);
    const renderedSections = parseIniSections(rendered);
    for (const profile of windowsProfiles) {
      expect(
        renderedSections.get(`profile ${profile}`)?.get("credential_process"),
      ).toContain(
        String.raw`\.local\bin\toolkit.exe" aws credential ${profile}`,
      );
    }
  },
  30_000,
);
