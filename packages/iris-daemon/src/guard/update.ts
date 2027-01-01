import { createHash } from "node:crypto";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { PermissionGate } from "#src/node/permissions/permission-gate.ts";

const CHAT_ID = "home";

async function hashStaged(file: string): Promise<string | null> {
  const staged = Bun.file(file);
  if (!(await staged.exists())) return null;
  const hash = createHash("sha256");
  for await (const chunk of staged.stream()) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Asks for a passkey when the last deploy left a new guard, then has the vault
 * install it. Without an answer the old one keeps running until the next start.
 */
export async function offerGuardUpdate(
  config: Pick<IrisDaemonConfig, "guardReleasePath">,
  permissions: PermissionGate,
): Promise<"none" | "installed" | "declined"> {
  const installed = await permissions.vault.readGuardVersion();
  const sha256 = await hashStaged(config.guardReleasePath);
  if (installed === null || sha256 === null || installed === sha256) {
    return "none";
  }
  const answer = await permissions.askForTask(
    { sessionId: CHAT_ID },
    "Update the Iris guard",
    [
      {
        // The vault replaces the wording with its own.
        type: "action",
        kind: "guard_update",
        scopeKey: "guard:update",
        scopeLabel: "Iris guard updates",
        label: "Install a new version of the Iris guard",
        fingerprint: sha256,
        onceOnly: true,
        details: {},
      },
    ],
  );
  if (!answer.allowed) return "declined";
  await permissions.vault.installGuard({
    chatId: CHAT_ID,
    sha256,
    path: config.guardReleasePath,
  });
  return "installed";
}

/** A failed update must not take the rest of Iris down with it. */
export async function updateGuardInBackground(
  ...args: Parameters<typeof offerGuardUpdate>
): Promise<void> {
  try {
    const result = await offerGuardUpdate(...args);
    if (result !== "none") {
      process.stderr.write(`iris-daemon guard update: ${result}\n`);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`iris-daemon guard update failed: ${detail}\n`);
  }
}
