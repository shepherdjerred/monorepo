import path from "node:path";

// Vendor source is an explicit local input, outside the public Docker build context.
const isXenForoUpload = (directory: string) =>
  Bun.file(path.resolve(directory, "src/XF.php")).exists();

const valueOf = (argv: readonly string[], flag: string) => {
  const index = argv.indexOf(flag);
  if (index === -1) return;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} requires a directory`);
  }
  return value;
};

export async function readIntegrationOptions(argv: readonly string[]) {
  const upload = argv[2];
  if (upload === undefined || !(await isXenForoUpload(upload))) {
    throw new Error(
      "Usage: local-integration.ts <licensed XenForo upload directory>",
    );
  }
  // Installs this older licensed release first, then upgrades its database to `upload`.
  const upgradeFrom = valueOf(argv, "--upgrade-from");
  if (upgradeFrom !== undefined && !(await isXenForoUpload(upgradeFrom))) {
    throw new Error(
      "--upgrade-from requires a licensed XenForo upload directory",
    );
  }
  return {
    upload,
    upgradeFrom,
    exportDirectory: valueOf(argv, "--export-styles"),
    preview: argv.includes("--preview"),
    // Runs only the Storm account sign-in cases. With --preview, keeps that forum open afterwards.
    accountSignIn: argv.includes("--account-sign-in"),
    keepOnFailure: argv.includes("--keep-on-failure"),
  };
}
