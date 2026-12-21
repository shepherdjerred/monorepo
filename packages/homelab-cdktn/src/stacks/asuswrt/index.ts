import type { Construct } from "constructs";
import { TerraformVariable } from "cdktn";
import { AsuswrtProvider } from "#generated/providers/asuswrt/provider/index.ts";
import { HomelabStack, pinnedProviderVersion } from "#src/homelab-stack.ts";
import { configureApAx88u, configureApBe86u } from "./aps.ts";
import { configureRouter } from "./router.ts";

/**
 * Configuration of the three home Asus devices, through the provider built
 * from `packages/terraform-provider-asuswrt`. The devices answer only on the
 * LAN, so the stack is planned and applied from a workstation, never by CI or
 * Delivery. See `packages/homelab/src/tofu/asuswrt/README.md`.
 *
 * Every value mirrors the live device except intentional desired-state changes
 * (e.g. IPv6 6rd tunnel MTU = 1480 and pinning ap_be86u's DHCP lease).
 */
export class AsuswrtStack extends HomelabStack {
  constructor(scope: Construct) {
    super(scope, "asuswrt", {
      requiredVersion: ">= 1.6.0",
      // Not published to a registry: the stack runner builds the provider
      // into a filesystem mirror at exactly this version.
      providerConstraints: {
        asuswrt: pinnedProviderVersion(
          "registry.opentofu.org/shepherdjerred/asuswrt",
        ),
      },
    });

    const username = new TerraformVariable(this, "asuswrt_username", {
      description:
        "Admin username for the Asus routers/APs (same on all three). Set via TF_VAR_asuswrt_username.",
      type: "string",
    });
    const password = new TerraformVariable(this, "asuswrt_password", {
      description:
        "Admin password for the Asus routers/APs (same on all three). Set via TF_VAR_asuswrt_password.",
      type: "string",
      sensitive: true,
    });

    // One aliased provider per device. All three share the same credentials,
    // serve a self-signed certificate and are reachable only on the LAN.
    const device = (alias: string, host: string): AsuswrtProvider =>
      new AsuswrtProvider(this, `asuswrt_${alias}`, {
        alias,
        host,
        port: 8443,
        https: true,
        insecure: true,
        username: username.stringValue,
        password: password.stringValue,
      });

    configureRouter(this, device("router", "192.168.1.1"));
    configureApAx88u(this, device("ap_ax88u", "192.168.1.214"));
    configureApBe86u(this, device("ap_be86u", "192.168.1.2"));
  }
}
