import { expect, test } from "vitest";
import { scoutSnapshotMode } from "#src/snapshot-mode.ts";

test("the default audit and explicit check mode do not write goldens", async () => {
  await expect(scoutSnapshotMode({}, [])).resolves.toBe("none");
  for (const argv of [
    ["--update-snapshots=none"],
    ["--update-snapshots", "none"],
    ["-u", "none"],
  ]) {
    await expect(scoutSnapshotMode({ CI: "true" }, argv)).resolves.toBe("none");
  }
});

test("explicit snapshot updates require the pinned Playwright image", async () => {
  const requirement = "require the pinned Linux Playwright image";
  await expect(
    scoutSnapshotMode({ SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS: "changed" }, []),
  ).rejects.toThrow(requirement);
  for (const argument of [
    "--update-snapshots",
    "--update-snapshots=changed",
    "-u",
  ]) {
    await expect(scoutSnapshotMode({}, [argument])).rejects.toThrow(
      requirement,
    );
  }
});
