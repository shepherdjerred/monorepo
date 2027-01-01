#!/usr/bin/env bash
# Import existing Asus device config into OpenTofu state.
#
# Idempotent: resources already in state are skipped, so it is safe to re-run
# after adding new resources. Run from packages/homelab/src/tofu with creds:
#
#   op run --env-file=.env -- ./asuswrt/import.sh
#
# Requires `tofu -chdir=asuswrt init` to have been run first.
set -euo pipefail

import_mario_kart=false
import_storm_forwards=false
import_be86u_lease=false
usage() {
  echo "Usage: $0 [--mario-kart-forwards-exist] [--storm-forwards-exist] [--be86u-lease-exists]" >&2
  exit 1
}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --mario-kart-forwards-exist) import_mario_kart=true ;;
    --storm-forwards-exist) import_storm_forwards=true ;;
    --be86u-lease-exists) import_be86u_lease=true ;;
    *) usage ;;
  esac
  shift
done

CHDIR="$(cd "$(dirname "$0")" && pwd)"
cd "$CHDIR/.."

# address <TAB> import-id. IDs: singletons=resource suffix (system/ipv6/wan/lan/
# firewall/admin), lease=MAC, port-forward=name, wireless=band or band.subunit.
# The addresses are the construct ids in packages/homelab-cdktn/src/stacks/asuswrt/,
# which synthesizes main.tf.json.
IMPORTS=$(
  cat <<'EOF'
asuswrt_system.router	system
asuswrt_ipv6.router_ipv6	ipv6
asuswrt_wan.router_wan	wan
asuswrt_lan.router_lan	lan
asuswrt_firewall.router_firewall	firewall
asuswrt_admin.router_admin	admin
asuswrt_dhcp_static_lease.ax88u_ap	24:4B:FE:D0:9B:A0
asuswrt_dhcp_static_lease.be86u_ap	60:CF:84:FD:9E:90
asuswrt_dhcp_static_lease.plex_host	08:BF:B8:D4:59:7F
asuswrt_dhcp_static_lease.lease_61	48:DA:35:6F:61:BF
asuswrt_dhcp_static_lease.lease_90	4C:B9:EA:97:90:5A
asuswrt_dhcp_static_lease.lease_43	50:26:EF:28:F1:DE
asuswrt_dhcp_static_lease.lease_173	50:26:EF:29:70:EE
asuswrt_dhcp_static_lease.lease_201	38:9B:73:B5:B7:F2
asuswrt_dhcp_static_lease.jerred_desktop	60:CF:84:79:0A:C7
asuswrt_port_forward.plex	Plex
asuswrt_port_forward.minecraft_java	Minecraft Java
asuswrt_port_forward.minecraft_tsmc_bedrock	The Storm Bedrock
asuswrt_port_forward.minecraft_tsmc_bedrock_signaling	The Storm Bedrock signaling
asuswrt_port_forward.minecraft_tsmc_bedrock_default	The Storm Bedrock default
asuswrt_port_forward.minecraft_tsmc_bedrock_default_signaling	The Storm Bedrock default signaling
asuswrt_port_forward.minecraft_tsmc_bedrock_gameplay	The Storm Bedrock gameplay
asuswrt_port_forward.mario_kart_http	Arcade HTTP
asuswrt_port_forward.mario_kart_https	Arcade HTTPS
asuswrt_port_forward.iw4x_udp	IW4x UDP
asuswrt_port_forward.iw4x_tcp	IW4x TCP
asuswrt_wireless_network.wl0	0
asuswrt_wireless_network.wl1	1
asuswrt_system.ax88u	system
asuswrt_lan.ax88u_lan	lan
asuswrt_admin.ax88u_admin	admin
asuswrt_wireless_network.ax88u_wl0	0
asuswrt_wireless_network.ax88u_wl1	1
asuswrt_system.be86u	system
asuswrt_lan.be86u_lan	lan
asuswrt_admin.be86u_admin	admin
asuswrt_wireless_network.be86u_wl0	0
asuswrt_wireless_network.be86u_wl1	1
asuswrt_wireless_network.be86u_wl0_1	0.1
asuswrt_wireless_network.be86u_wl1_1	1.1
EOF
)

# `state list` exits 0 with empty output for a state with zero resources
# (a brand-new backend nothing has been imported/applied into yet), so no
# empty-state special-casing is needed here: a nonzero exit is always a real
# failure (auth, connectivity, or a corrupt state) and must abort the script
# rather than being treated as "nothing imported yet" and masked.
existing="$(tofu -chdir=asuswrt state list)"

while IFS=$'\t' read -r addr id; do
  [ -z "$addr" ] && continue
  if grep -qxF "$addr" <<<"$existing"; then
    echo "skip   $addr (already in state)"
    continue
  fi
  # These are new managed rules, not pre-existing router configuration. Only
  # adopt them when the operator has confirmed they already exist remotely.
  case "$addr" in
    asuswrt_port_forward.mario_kart_http | asuswrt_port_forward.mario_kart_https)
      if [ "$import_mario_kart" == false ]; then
        echo "skip   $addr (created by apply; use --mario-kart-forwards-exist to adopt)"
        continue
      fi
      ;;
    asuswrt_port_forward.minecraft_java | \
      asuswrt_port_forward.minecraft_tsmc_bedrock_signaling | \
      asuswrt_port_forward.minecraft_tsmc_bedrock_default | \
      asuswrt_port_forward.minecraft_tsmc_bedrock_default_signaling | \
      asuswrt_port_forward.minecraft_tsmc_bedrock_gameplay)
      if [ "$import_storm_forwards" == false ]; then
        echo "skip   $addr (created by apply; use --storm-forwards-exist to adopt)"
        continue
      fi
      ;;
    asuswrt_dhcp_static_lease.be86u_ap)
      if [ "$import_be86u_lease" == false ]; then
        echo "skip   $addr (created by apply; use --be86u-lease-exists to adopt)"
        continue
      fi
      ;;
  esac
  echo "import $addr <= $id"
  tofu -chdir=asuswrt import "$addr" "$id"
done <<EOF
$IMPORTS
EOF

echo "Done. Run: op run --env-file=.env -- tofu -chdir=asuswrt plan"
