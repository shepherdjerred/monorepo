import { resolve } from "node:path";
import {
  packageRoot,
  runCommand,
  verifyBundleAssets,
  verifyCommonBundleMetadata,
} from "./verify-common.ts";

const appPath = resolve(packageRoot, "dist", "notarized", "QuotaBar.app");

const resources = await verifyCommonBundleMetadata(appPath);
await verifyBundleAssets(resources);

runCommand([
  "codesign",
  "--verify",
  "--deep",
  "--strict",
  "--verbose=2",
  appPath,
]);
runCommand(["xcrun", "stapler", "validate", appPath]);
runCommand(["spctl", "--assess", "--type", "execute", "--verbose=4", appPath]);
console.log(`Verified notarized Developer ID app ${appPath}`);
