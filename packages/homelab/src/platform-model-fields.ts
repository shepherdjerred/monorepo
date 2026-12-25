/** Field patterns and refinements the platform model schema is built from. */
import { z } from "zod";

export const dnsName = z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/);
export const dnsLabel = z.string().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
export const tailscaleTag = z.string().regex(/^tag:[a-z0-9-]+$/);
export const bucketName = z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
export const onePasswordItemTitle = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,62}$/);

export function duplicates<ITEM>(
  items: ITEM[],
  key: (item: ITEM) => string,
): string[] {
  const keys = items.map((item) => key(item));
  return [...new Set(keys.filter((item, index) => keys.indexOf(item) < index))];
}

/** A Zod refinement: no two items share a key. */
export function unique<ITEM>(
  key: (item: ITEM) => string,
  label: string,
): (items: ITEM[], context: z.RefinementCtx) => void {
  return (items, context) => {
    const repeated = duplicates(items, key);
    if (repeated.length > 0)
      context.addIssue({
        code: "custom",
        message: `Duplicate ${label}: ${repeated.join(", ")}`,
      });
  };
}

/**
 * A personal machine the Tracker dispatcher starts agents on over SSH. The
 * Macs use a rootless sshd on 2222 because Tailscale SSH owns port 22 there
 * and does not admit the tagged dispatcher. `hostKey` pins the machine; update
 * it when the machine's SSH host key is regenerated. `machineId` is the
 * lowercase computer name, needed when it differs from the tailnet `host`.
 */
const AgentWorkerSchema = z.strictObject({
  host: dnsLabel,
  machineId: dnsLabel.optional(),
  user: z.string().min(1),
  sshPort: z.union([z.literal(22), z.literal(2222)]),
  platform: z.enum(["darwin", "win32"]),
  repoRoot: z.string().min(1),
  hostKey: z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/]+=*$/),
});

export const AgentWorkersSchema = z
  .array(AgentWorkerSchema)
  .superRefine(unique((worker) => worker.host, "agent worker host"));
