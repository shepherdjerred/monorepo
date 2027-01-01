import { createHash } from "node:crypto";
import type {
  ActionItem,
  Permission,
} from "@shepherdjerred/iris-protocol/permissions";
import type { PermissionVault } from "#src/node/permissions/vault-client.ts";
import {
  decideEgress,
  type EgressDecision,
} from "#src/node/sandbox/egress-policy.ts";
import type {
  ExecOwner,
  ExecTokenRegistry,
} from "#src/node/sandbox/exec-tokens.ts";

/** Asks for one homelab site, for a task that has no tool of its own for it. */
export function describeSite(host: string, reason?: string): ActionItem {
  const scopeKey = `site:${host}`;
  return {
    type: "action",
    kind: "site_access",
    scopeKey,
    scopeLabel: `${host} (direct access)`,
    label: `Use ${host} directly`,
    ...(reason === undefined ? {} : { reason }),
    fingerprint: createHash("sha256").update(scopeKey).digest("hex"),
    onceOnly: false,
    details: {
      Site: `https://${host}`,
      Allows: "Reading it, and changing anything it lets this Mac change",
    },
  };
}

export type DecideForCommand = (
  host: string,
  port: number,
  token: string | null,
) => Promise<EgressDecision>;

/**
 * Lets a command reach a homelab site that was approved for its chat. The chat
 * comes from the command's own token, so a command can't use another chat's.
 */
export function createSiteAccess(options: {
  readonly vault: Pick<PermissionVault, "usePermission">;
  readonly tokens: ExecTokenRegistry;
  /** Heartbeat runs can't use an approval given for something else. */
  readonly isAutonomousCall: (toolCallId: string) => boolean;
  readonly decide?: (host: string, port: number) => Promise<EgressDecision>;
}): DecideForCommand {
  const { vault, tokens } = options;
  const decide = options.decide ?? decideEgress;
  // A page takes many connections, so "once" means one command, not one of them.
  const openSites = new WeakMap<
    ExecOwner,
    Map<string, Promise<Permission | null>>
  >();

  async function isOpen(owner: ExecOwner, host: string): Promise<boolean> {
    const sites =
      openSites.get(owner) ?? new Map<string, Promise<Permission | null>>();
    openSites.set(owner, sites);
    const { scopeKey, fingerprint, onceOnly } = describeSite(host);
    const pending =
      sites.get(host) ??
      vault.usePermission({
        chatId: owner.sessionId,
        scopeKey,
        fingerprint,
        onceOnly,
      });
    sites.set(host, pending);
    let permission: Permission | null = null;
    try {
      permission = await pending;
    } finally {
      // Ask the vault again next time: an approval may come later, and a
      // lasting one may be turned off while the command is still running.
      if (permission?.singleUse !== true && sites.get(host) === pending) {
        sites.delete(host);
      }
    }
    return permission !== null;
  }

  return async (rawHost, port, token) => {
    const decision = await decide(rawHost, port);
    if (decision.ok || decision.site === undefined) return decision;
    const owner = tokens.resolve(token);
    if (owner === null) return decision;
    if (options.isAutonomousCall(owner.toolCallId)) {
      return {
        ok: false,
        reason: `Heartbeat runs can't reach ${decision.site.host} directly.`,
      };
    }
    try {
      return (await isOpen(owner, decision.site.host))
        ? { ok: true, addresses: decision.site.addresses }
        : decision;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, reason: `${decision.site.host}: ${detail}` };
    }
  };
}
