import { z } from "zod";

const DescriptorSchema = z.coerce.number().int().min(3).max(9);

/**
 * Unlock the per-commit lock `checkout.sh` took on `descriptor`. Bun passes a
 * child only the descriptors its stdio array names, each at its own index, so
 * flock receives the locked descriptor at the same number. Unlocking the open
 * file description frees it for every waiter while this process keeps running.
 */
export function unlockDescriptor(descriptor: number): void {
  const passed = Array.from({ length: descriptor - 2 }, (_, offset) =>
    offset + 3 === descriptor ? descriptor : "ignore",
  );
  const result = Bun.spawnSync(["flock", "--unlock", String(descriptor)], {
    stdio: ["ignore", "ignore", "inherit", ...passed],
    windowsHide: true,
  });
  if (result.exitCode !== 0)
    throw new Error("Could not release the source commit lock");
}

/**
 * `checkout.sh` names the descriptor holding this commit's exclusive lock only
 * on a miss that may publish. The returned release lets the commit's waiting
 * workflows proceed once this miss will not publish.
 */
export function commitLockRelease(
  value: string | undefined,
): (() => void) | undefined {
  if (value === undefined) return undefined;
  const descriptor = DescriptorSchema.parse(value);
  return () => {
    unlockDescriptor(descriptor);
  };
}
