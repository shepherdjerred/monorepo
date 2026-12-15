import { join, resolve } from "node:path";
import {
  packageRoot,
  runCommand,
  verifyBundleAssets,
  verifyCommonBundleMetadata,
} from "./verify-common.ts";

const appPath = resolve(packageRoot, "dist", "QuotaBar.app");

if (
  !(await Bun.file(
    join(packageRoot, "Resources", "Brim.icon", "icon.json"),
  ).exists())
) {
  throw new Error("Brim Icon Composer document is missing.");
}

const resources = await verifyCommonBundleMetadata(appPath);
runCommand([
  "codesign",
  "--verify",
  "--deep",
  "--strict",
  "--verbose=2",
  appPath,
]);

const resourceBundle = join(resources, "QuotaBar_QuotaBar.bundle");
const structuredResourceDirectory = join(
  resourceBundle,
  "Contents",
  "Resources",
);
const resourceDirectory = (await Bun.file(
  join(resourceBundle, "Contents", "Info.plist"),
).exists())
  ? structuredResourceDirectory
  : resourceBundle;
await verifyBundleAssets(resourceDirectory);
console.log(`Verified ${appPath}`);
