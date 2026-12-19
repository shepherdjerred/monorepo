import path from "node:path";

const root = path.resolve(import.meta.dir, "../../..");

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid native dependency metadata object.");
  return Object.fromEntries(Object.entries(value));
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value))
    throw new TypeError("Invalid native dependency metadata array.");
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string" || !value)
    throw new Error("Missing native dependency metadata string.");
  return value;
}

export type NativeNoticeOptions = {
  readonly platform?: string;
  readonly outputDirectory?: string;
  readonly repoRoot?: string;
};

const platformTargets: Record<string, string[]> = {
  macos: ["aarch64-apple-darwin", "x86_64-apple-darwin"],
  ios: ["aarch64-apple-ios", "aarch64-apple-ios-sim", "x86_64-apple-ios"],
  android: ["aarch64-linux-android", "x86_64-linux-android"],
  windows: ["x86_64-pc-windows-msvc"],
};

export function parseNoticeArguments(
  argv: readonly string[],
  repoRoot = root,
): { platform: string; outputDirectory?: string } {
  let platform = "macos";
  let outputDirectory: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === undefined)
      throw new RangeError(
        `Missing native notice argument at ${String(index)}.`,
      );
    switch (argument) {
      case "--ios": {
        platform = "ios";
        break;
      }
      case "--platform": {
        platform = text(argv[++index]);
        break;
      }
      case "--output-dir": {
        outputDirectory = path.resolve(repoRoot, text(argv[++index]));
        break;
      }
      default:
        throw new Error(`Unknown native notice argument: ${argument}.`);
    }
  }
  if (platformTargets[platform] === undefined)
    throw new Error(`Unsupported native notice platform: ${platform}.`);
  if (
    outputDirectory === undefined &&
    (platform === "windows" || platform === "android")
  )
    throw new Error(
      "Portable native notices require an explicit output directory.",
    );
  return outputDirectory === undefined
    ? { platform }
    : { platform, outputDirectory };
}

async function sourceInputs(
  platform: string,
  repoRoot: string,
): Promise<Record<string, string>> {
  const files = new Set([
    "LICENSE",
    "packages/tasknotes-macos/scripts/generate-native-notices.ts",
  ]);
  if (platform === "macos") {
    files.add("packages/tasknotes-macos/Package.swift");
    files.add("packages/tasknotes-macos/Package.resolved");
  }
  const result: Record<string, string> = {};
  for (const file of [...files].sort()) {
    result[file] = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(path.join(repoRoot, file)).arrayBuffer())
      .digest("hex");
  }
  return result;
}

type NoticeInventoryEntry = {
  name: string;
  version: string;
  license: string;
  files: string[];
};

async function resolveKeyboardShortcuts(macRoot: string): Promise<void> {
  const licenseFile = Bun.file(
    path.join(macRoot, ".build/checkouts/KeyboardShortcuts/license"),
  );
  if ((await licenseFile.exists()) || Bun.which("swift") === null) return;
  const resolveChild = Bun.spawn(["swift", "package", "resolve"], {
    cwd: macRoot,
    stdout: "ignore",
    stderr: "inherit",
    windowsHide: true,
  });
  if ((await resolveChild.exited) !== 0) {
    throw new Error("swift package resolve failed before notice generation.");
  }
}

async function keyboardShortcutsNotice(
  macRoot: string,
): Promise<{ section: string; entry: NoticeInventoryEntry }> {
  const license = path.join(
    macRoot,
    ".build/checkouts/KeyboardShortcuts/license",
  );
  if (!(await Bun.file(license).exists())) {
    throw new Error(
      "Run swift package resolve before generating macOS notices.",
    );
  }
  const resolved = record(
    await Bun.file(path.join(macRoot, "Package.resolved")).json(),
  );
  const shortcut = array(resolved["pins"])
    .map((pin) => record(pin))
    .find((item) => item["identity"] === "keyboardshortcuts");
  if (shortcut === undefined) {
    throw new Error(
      "KeyboardShortcuts is missing from the locked Swift package inventory.",
    );
  }
  const version = text(record(shortcut["state"])["version"]);
  return {
    section: `\n===== KeyboardShortcuts ${version} (MIT) =====\n${await Bun.file(license).text()}\n`,
    entry: {
      name: "KeyboardShortcuts",
      version,
      license: "MIT",
      files: ["license"],
    },
  };
}

export async function generateNativeNotices(
  options: NativeNoticeOptions = {},
): Promise<{ count: number; destination: string }> {
  const repoRoot = options.repoRoot ?? root;
  const macRoot = path.join(repoRoot, "packages/tasknotes-macos");
  const platform = options.platform ?? "macos";
  const targets = platformTargets[platform];
  if (targets === undefined)
    throw new Error(`Unsupported native notice platform: ${platform}.`);
  if (
    (platform === "windows" || platform === "android") &&
    options.outputDirectory === undefined
  ) {
    throw new Error(
      "Portable native notices require an explicit output directory.",
    );
  }

  if (platform === "macos") await resolveKeyboardShortcuts(macRoot);

  const inputs = await sourceInputs(platform, repoRoot);
  const sections = [
    "Facet native third-party notices\nGenerated from the locked native dependency graph.\n",
  ];
  const inventory: NoticeInventoryEntry[] = [];

  if (platform === "macos") {
    const dependency = await keyboardShortcutsNotice(macRoot);
    sections.push(dependency.section);
    inventory.push(dependency.entry);
  } else {
    sections.push(
      "\nNo third-party native libraries are linked into this platform target.\n",
    );
  }

  const destination =
    options.outputDirectory ?? path.join(macRoot, "Resources", platform);
  if (
    JSON.stringify(inputs) !==
    JSON.stringify(await sourceInputs(platform, repoRoot))
  ) {
    throw new Error(
      "Native notice source inputs changed during generation; retry at a stable producer checkpoint.",
    );
  }
  await Bun.write(
    path.join(destination, "ThirdPartyNotices.txt"),
    sections.join(""),
  );
  await Bun.write(
    path.join(destination, "FirstPartyLicense.txt"),
    await Bun.file(path.join(repoRoot, "LICENSE")).arrayBuffer(),
  );
  const inventoryPath =
    options.outputDirectory === undefined
      ? path.join(macRoot, `.build/native-license-inventory-${platform}.json`)
      : path.join(destination, "native-license-inventory.json");
  const inventoryJSON = JSON.stringify(
    {
      schemaVersion: 1,
      platform,
      targets,
      sourceInputs: inputs,
      dependencies: inventory,
    },
    null,
    2,
  );
  await Bun.write(inventoryPath, inventoryJSON);
  if (options.outputDirectory === undefined) {
    await Bun.write(
      path.join(destination, "native-license-inventory.json"),
      inventoryJSON,
    );
  }
  return { count: inventory.length, destination };
}

if (import.meta.main) {
  const parsed = parseNoticeArguments(process.argv.slice(2));
  const result = await generateNativeNotices(parsed);
  process.stdout.write(
    `Generated native notices for ${String(result.count)} locked dependencies in ${result.destination}.\n`,
  );
}
