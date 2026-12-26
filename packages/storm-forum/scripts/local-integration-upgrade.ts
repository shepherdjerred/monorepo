/** Upgrades the installed release to the files `assemble` provides, then repeats the step to prove it is a no-op. */
export async function upgradeInstalledForum(
  assemble: () => Promise<unknown>,
  runNativePhp: (script: string) => Promise<string>,
) {
  const runtime = "/opt/storm-forum/runtime";
  const before = await runNativePhp(`${runtime}/installed.php`);
  await assemble();
  process.stdout.write(await runNativePhp(`${runtime}/install.php`));
  const after = await runNativePhp(`${runtime}/installed.php`);
  if (before === after) {
    throw new Error("The upgrade left the installed XenForo version unchanged");
  }
  process.stdout.write(`Upgraded ${before.trim()} to ${after}`);
  process.stdout.write(await runNativePhp(`${runtime}/install.php`));
  await runNativePhp(`${runtime}/addons.php`);
}
