type Environment = Readonly<Record<string, string | undefined>>;

async function usesPinnedBrowserImage(
  environment: Environment,
): Promise<boolean> {
  if (process.platform !== "linux" || process.arch !== "x64") return false;
  if (!(await Bun.file("/ms-playwright/.docker-info").exists())) return false;

  const pin = new URL(
    "../../../../../ci/ci-playwright/DIGEST",
    import.meta.url,
  );
  const digest = await Bun.file(pin).text();
  return (
    environment["CI_PLAYWRIGHT_IMAGE"]?.endsWith(`@${digest.trim()}`) === true
  );
}

export async function scoutSnapshotMode(
  environment: Environment,
  argv: readonly string[],
): Promise<"changed" | "none"> {
  const mode = environment["SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS"];
  const cliUpdate = argv.some((argument, index) => {
    if (argument === "--update-snapshots" || argument === "-u") {
      return argv[index + 1] !== "none";
    }
    if (argument === "--update-snapshots=none" || argument === "-u=none") {
      return false;
    }
    return (
      argument.startsWith("--update-snapshots=") || /^-u=?\w+$/u.test(argument)
    );
  });
  if (
    (mode === "changed" || cliUpdate) &&
    !(await usesPinnedBrowserImage(environment))
  ) {
    throw new Error(
      "Scout golden writes require the pinned Linux Playwright image. Run bun run e2e:affected -- --scout-goldens.",
    );
  }
  return mode === "changed" ? "changed" : "none";
}
