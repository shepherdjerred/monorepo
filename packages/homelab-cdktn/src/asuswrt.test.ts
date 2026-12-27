import { expect, test } from "vitest";
import { z } from "zod";
import { asuswrtProviderPin } from "homelab/scripts/tofu/asuswrt-provider.ts";
import {
  ProviderBlocksSchema,
  VariablesSchema,
  VersionedTerraformSchema,
  useSynthesizedApp,
} from "#src/testing.ts";

// This stack's state is not encrypted, so it has no `encryption` block.
const ConfigurationSchema = z.looseObject({
  terraform: VersionedTerraformSchema.partial({ encryption: true }),
  provider: ProviderBlocksSchema,
  variable: VariablesSchema,
  resource: z.record(
    z.string(),
    z.record(z.string(), z.looseObject({ provider: z.string() })),
  ),
});

const readStack = useSynthesizedApp();
const asuswrt = () => readStack("asuswrt", ConfigurationSchema);

/** Every address of the stack's state, with the device alias that owns it. */
const ADDRESSES = {
  "asuswrt_admin.ax88u_admin": "ap_ax88u",
  "asuswrt_admin.be86u_admin": "ap_be86u",
  "asuswrt_admin.router_admin": "router",
  "asuswrt_dhcp_static_lease.ax88u_ap": "router",
  "asuswrt_dhcp_static_lease.be86u_ap": "router",
  "asuswrt_dhcp_static_lease.jerred_desktop": "router",
  "asuswrt_dhcp_static_lease.lease_173": "router",
  "asuswrt_dhcp_static_lease.lease_201": "router",
  "asuswrt_dhcp_static_lease.lease_43": "router",
  "asuswrt_dhcp_static_lease.lease_61": "router",
  "asuswrt_dhcp_static_lease.lease_90": "router",
  "asuswrt_dhcp_static_lease.plex_host": "router",
  "asuswrt_firewall.router_firewall": "router",
  "asuswrt_ipv6.router_ipv6": "router",
  "asuswrt_lan.ax88u_lan": "ap_ax88u",
  "asuswrt_lan.be86u_lan": "ap_be86u",
  "asuswrt_lan.router_lan": "router",
  "asuswrt_port_forward.iw4x_tcp": "router",
  "asuswrt_port_forward.iw4x_udp": "router",
  "asuswrt_port_forward.mario_kart_http": "router",
  "asuswrt_port_forward.mario_kart_https": "router",
  "asuswrt_port_forward.minecraft_java": "router",
  "asuswrt_port_forward.minecraft_tsmc_bedrock": "router",
  "asuswrt_port_forward.minecraft_tsmc_bedrock_default": "router",
  "asuswrt_port_forward.minecraft_tsmc_bedrock_default_signaling": "router",
  "asuswrt_port_forward.minecraft_tsmc_bedrock_signaling": "router",
  "asuswrt_port_forward.minecraft_tsmc_bedrock_gameplay": "router",
  "asuswrt_port_forward.minecraft_tsmc_voicechat": "router",
  "asuswrt_port_forward.plex": "router",
  "asuswrt_system.ax88u": "ap_ax88u",
  "asuswrt_system.be86u": "ap_be86u",
  "asuswrt_system.router": "router",
  "asuswrt_wan.router_wan": "router",
  "asuswrt_wireless_network.ax88u_wl0": "ap_ax88u",
  "asuswrt_wireless_network.ax88u_wl1": "ap_ax88u",
  "asuswrt_wireless_network.be86u_wl0": "ap_be86u",
  "asuswrt_wireless_network.be86u_wl0_1": "ap_be86u",
  "asuswrt_wireless_network.be86u_wl1": "ap_be86u",
  "asuswrt_wireless_network.be86u_wl1_1": "ap_be86u",
  "asuswrt_wireless_network.wl0": "router",
  "asuswrt_wireless_network.wl1": "router",
} as const;

test("asuswrt keeps every address of its state on the device that owns it", () => {
  const { resource, ...rest } = asuswrt();
  // State records each resource's provider alias, so a resource moved to
  // another device's provider would be planned against the wrong device.
  const owners = Object.fromEntries(
    Object.entries(resource).flatMap(([type, byName]) =>
      Object.entries(byName).map(([name, { provider }]) => [
        `${type}.${name}`,
        provider,
      ]),
    ),
  );
  expect(owners).toEqual(
    Object.fromEntries(
      Object.entries(ADDRESSES).map(([address, alias]) => [
        address,
        `asuswrt.${alias}`,
      ]),
    ),
  );
  expect(rest).not.toHaveProperty("import");
  expect(rest).not.toHaveProperty("moved");
  expect(rest).not.toHaveProperty("removed");
});

test("asuswrt configures one aliased provider per device with the shared login", () => {
  const { provider, variable } = asuswrt();
  expect(provider["asuswrt"]).toEqual(
    [
      { alias: "router", host: "192.168.1.1" },
      { alias: "ap_ax88u", host: "192.168.1.214" },
      { alias: "ap_be86u", host: "192.168.1.2" },
    ].map((device) => ({
      ...device,
      port: 8443,
      https: true,
      insecure: true,
      username: "${var.asuswrt_username}",
      password: "${var.asuswrt_password}",
    })),
  );
  expect(Object.keys(variable).toSorted()).toEqual([
    "asuswrt_password",
    "asuswrt_username",
  ]);
  expect(variable["asuswrt_password"]).toMatchObject({ sensitive: true });
  expect(variable["asuswrt_username"]).not.toHaveProperty("sensitive");
});

test("asuswrt never manages a wireless passphrase or the BE86U backhaul SSIDs", () => {
  const { resource } = asuswrt();
  const wireless = resource["asuswrt_wireless_network"] ?? {};
  expect(Object.keys(wireless)).toHaveLength(8);
  for (const [name, network] of Object.entries(wireless)) {
    // Never read back from the device: managing it would hide drift.
    expect(network, name).not.toHaveProperty("wpa_passphrase");
    if (network.provider === "asuswrt.ap_be86u" && !("subunit" in network)) {
      // Root wl0/wl1 on Merlin 3006 SDN carry the hidden MAINBH backhaul SSID.
      expect(network, name).not.toHaveProperty("ssid");
      expect(network, name).not.toHaveProperty("auth_mode");
      expect(network, name).not.toHaveProperty("crypto");
      expect(network, name).not.toHaveProperty("hidden");
    }
  }
  expect(wireless["be86u_wl0_1"]).toMatchObject({
    band: 0,
    subunit: 1,
    ssid: "Jerred",
    auth_mode: "psk2sae",
    mfp: 1,
  });
  expect(wireless["be86u_wl1_1"]).toMatchObject({
    band: 1,
    subunit: 1,
    ssid: "Jerred",
    auth_mode: "psk2sae",
    mfp: 1,
  });
});

test("asuswrt sets the router 6rd tunnel MTU to 1480", () => {
  const { resource } = asuswrt();
  expect(resource["asuswrt_ipv6"]?.["router_ipv6"]).toMatchObject({
    service: "6rd",
    sixrd_router: "205.171.2.64",
    sixrd_prefix: "2602::",
    sixrd_prefix_length: 24,
    tunnel_mtu: 1480,
  });
});

test("asuswrt requires exactly the provider version built from this repository", async () => {
  const { terraform } = asuswrt();
  const pin = await asuswrtProviderPin();
  expect(pin.bindings).toBe(true);
  expect(terraform.required_providers).toEqual({
    asuswrt: { source: "shepherdjerred/asuswrt", version: pin.version },
  });
  expect(terraform.required_version).toBe(">= 1.6.0");
  expect(terraform).not.toHaveProperty("encryption");
});
