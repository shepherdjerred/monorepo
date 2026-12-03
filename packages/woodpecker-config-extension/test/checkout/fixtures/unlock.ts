// Stands in for the checkout helper after checkout.sh's exec: optionally
// releases the commit lock it inherited on CI_SOURCE_COMMIT_LOCK_FD, reports,
// then keeps running so a waiter can only succeed through the release.
import { z } from "zod";
import { commitLockRelease } from "#src/checkout/commit-lock.ts";

const [mode] = z.tuple([z.enum(["release", "hold"])]).parse(Bun.argv.slice(2));
const release = commitLockRelease(Bun.env["CI_SOURCE_COMMIT_LOCK_FD"]);
if (release === undefined) throw new Error("No commit lock descriptor");
if (mode === "release") release();
await Bun.write(Bun.stdout, "ready\n");
await Bun.sleep(60_000);
