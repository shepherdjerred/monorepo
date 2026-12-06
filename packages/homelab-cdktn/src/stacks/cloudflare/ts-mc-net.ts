import { TerraformOutput } from "cdktn";
import type { TerraformStack, TerraformVariable } from "cdktn";
import { TurnstileWidget } from "#generated/providers/cloudflare/turnstile-widget/index.ts";
import type { Zone } from "#generated/providers/cloudflare/zone/index.ts";
import { cname, srvRecords } from "#src/stacks/cloudflare/records.ts";
import { adopt, protect } from "#src/state-migrations.ts";

/**
 * Records of ts-mc.net the platform model does not declare; its tunnel
 * hostnames are rendered by `platform.ts`. `storage.ts-mc.net` is absent:
 * that record belongs to `cloudflare_r2_custom_domain.ts_mc`.
 */
export function tsMcNet(stack: TerraformStack, zone: Zone): void {
  // Java and Bedrock share IPv4 router forwards. A global address on the
  // Talos host alone cannot serve clients on those ports over IPv6.
  const game = { content: "ipv4.ddns.sjer.red", proxied: false };
  adopt(
    cname(stack, "ts_mc_net_cname_mc", zone, { name: "mc", ...game }),
    `${zone.id}/56d46d8125013e5c7e2a20575f4455fc`,
  );
  protect(
    cname(stack, "ts_mc_net_cname_minecraft", zone, {
      name: "minecraft",
      ...game,
    }),
  );

  const minecraft = {
    priority: 0,
    weight: 5,
    port: 25_565,
    target: "mc.ts-mc.net",
  };
  srvRecords(stack, zone, {
    ts_mc_net_srv_minecraft: { name: "_minecraft._tcp", ...minecraft },
    ts_mc_net_srv_minecraft_join: {
      name: "_minecraft._tcp.join",
      ...minecraft,
    },
  });
}

/**
 * The Storm forum's Turnstile widget. Its keys are transferred from protected
 * Tofu state into the dedicated 1Password runtime items through authenticated
 * tooling, never repository files.
 */
export function stormForumTurnstile(
  stack: TerraformStack,
  accountId: TerraformVariable,
): void {
  const widget = new TurnstileWidget(stack, "storm_forum", {
    accountId: accountId.stringValue,
    name: "The Storm forum",
    domains: ["ts-mc.net", "storm-forum-beta.tailnet-1a49.ts.net"],
    mode: "managed",
  });
  new TerraformOutput(stack, "storm_forum_turnstile_site_key", {
    value: widget.sitekey,
    sensitive: true,
  });
  new TerraformOutput(stack, "storm_forum_turnstile_secret_key", {
    value: widget.secret,
    sensitive: true,
  });
}
