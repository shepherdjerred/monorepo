import type { Construct } from "constructs";
import { Admin } from "#generated/providers/asuswrt/admin/index.ts";
import { DhcpStaticLease } from "#generated/providers/asuswrt/dhcp-static-lease/index.ts";
import { Firewall } from "#generated/providers/asuswrt/firewall/index.ts";
import { Ipv6 } from "#generated/providers/asuswrt/ipv6/index.ts";
import { Lan } from "#generated/providers/asuswrt/lan/index.ts";
import { PortForward } from "#generated/providers/asuswrt/port-forward/index.ts";
import type { AsuswrtProvider } from "#generated/providers/asuswrt/provider/index.ts";
import { System } from "#generated/providers/asuswrt/system/index.ts";
import { Wan } from "#generated/providers/asuswrt/wan/index.ts";
import { WirelessNetwork } from "#generated/providers/asuswrt/wireless-network/index.ts";

/** RT-AX88U Pro @ 192.168.1.1 (main router, sw_mode=1). */
export function configureRouter(
  scope: Construct,
  router: AsuswrtProvider,
): void {
  configureRouterCore(scope, router);
  configureRouterLeases(scope, router);
  configureRouterPortForwards(scope, router);
  configureRouterWireless(scope, router);
}

function configureRouterCore(scope: Construct, router: AsuswrtProvider): void {
  new System(scope, "router", {
    provider: router,
    hostname: "RT-AX88U_Pro-74C0", // NVRAM lan_hostname
    timezone: "PST8DST",
    ntpServer0: "pool.ntp.org",
    ntpServer1: "time.nist.gov",
  });

  // CenturyLink/Quantum 6rd tunnel over 1500-byte IPv4 WAN. Setting
  // tunnelMtu=1480 (1500 - 20-byte IPv4 header) avoids blackholing larger
  // IPv6 frames when PMTUD ICMPv6 Packet Too Big is dropped upstream.
  new Ipv6(scope, "router_ipv6", {
    provider: router,
    service: "6rd",
    interfaceDev: "ppp",
    dhcpPd: true,
    sixrdDhcp: false,
    sixrdRouter: "205.171.2.64",
    sixrdPrefix: "2602::",
    sixrdPrefixLength: 24,
    sixrdIpv4MaskLength: 0,
    tunnelMtu: 1480,
    tunnelTtl: 255,
    radvd: true,
    autoconfType: 0,
    dnsAuto: true,
    dhcpLifetime: 86_400,
    acceptDefaultRouter: true,
    firewallEnabled: true,
    dropNs: false,
  });

  new Wan(scope, "router_wan", {
    provider: router,
    enabled: true,
    proto: "dhcp",
    mtu: 1500,
    natEnabled: true,
    natType: 0,
    upnpEnabled: true,
    upnpSecure: true,
    upnpMinPortInt: 1024,
    upnpMaxPortInt: 65_535,
    upnpMinPortExt: 1,
    upnpMaxPortExt: 65_535,
    dnsAuto: false,
    dns1: "45.90.28.219", // NextDNS primary
    dns2: "45.90.30.219", // NextDNS secondary
    dnsOverTlsEnabled: false,
    dnsOverTlsProfile: 1,
    dnssecEnabled: false,
    dhcpQueryEnabled: true,
    dualwanMode: "wan none",
  });

  new Lan(scope, "router_lan", {
    provider: router,
    proto: "static",
    ipAddress: "192.168.1.1",
    netmask: "255.255.255.0",
    gateway: "0.0.0.0",
    dnsAuto: false,
    stpEnabled: true,
    dhcpEnabled: true,
    dhcpStart: "192.168.1.2",
    dhcpEnd: "192.168.1.254",
    dhcpLeaseSeconds: 86_400,
    dhcpStaticEnabled: true,
    dhcpQueryLog: true,
  });

  new Firewall(scope, "router_firewall", {
    provider: router,
    enabled: true,
    dosProtection: false,
    logMode: "none",
    respondWanPing: false,
    portForwardingEnabled: true,
    portTriggerEnabled: false,
    passthroughPptp: true,
    passthroughL2Tp: true,
    passthroughIpsec: true,
    passthroughRtsp: true,
    passthroughH323: true,
    passthroughSip: true,
  });

  new Admin(scope, "router_admin", {
    provider: router,
    httpEnable: 1,
    httpLanPort: 80,
    httpsLanPort: 8443,
    httpAutoLogoutMinutes: 30,
    httpsCertSave: true,
    wanWebAccess: false,
    sshdEnable: 0,
    sshdPort: 22,
    sshdPasswordAuth: true,
    sshdPortForwarding: false,
    telnetdEnable: false,
    jffsEnabled: true,
    wpsEnabled: false,
    sambaEnabled: true,
    ftpEnabled: false,
    dlnaEnabled: true,
    ddnsEnabled: false,
    logLevel: 6,
    consoleLogLevel: 5,
    rebootScheduleEnabled: false,
    rebootSchedule: "00000000000",
    qosEnabled: false,
    flowCacheDisabled: false,
    runnerDisabled: false,
    smartConnect: 0,
  });
}

function configureRouterLeases(
  scope: Construct,
  router: AsuswrtProvider,
): void {
  new DhcpStaticLease(scope, "ax88u_ap", {
    provider: router,
    mac: "24:4B:FE:D0:9B:A0",
    ip: "192.168.1.214",
    hostname: "RT-AX88U-9BA0",
  });
  // Pin the RT-BE86U AP (lan_proto=dhcp) to the IP this stack connects to.
  new DhcpStaticLease(scope, "be86u_ap", {
    provider: router,
    mac: "60:CF:84:FD:9E:90",
    ip: "192.168.1.2",
    hostname: "RT-BE86U-9E90",
  });
  new DhcpStaticLease(scope, "plex_host", {
    provider: router,
    mac: "08:BF:B8:D4:59:7F",
    ip: "192.168.1.81",
  });
  new DhcpStaticLease(scope, "lease_61", {
    provider: router,
    mac: "48:DA:35:6F:61:BF",
    ip: "192.168.1.61",
  });
  new DhcpStaticLease(scope, "lease_90", {
    provider: router,
    mac: "4C:B9:EA:97:90:5A",
    ip: "192.168.1.90",
  });
  new DhcpStaticLease(scope, "lease_43", {
    provider: router,
    mac: "50:26:EF:28:F1:DE",
    ip: "192.168.1.43",
  });
  new DhcpStaticLease(scope, "lease_173", {
    provider: router,
    mac: "50:26:EF:29:70:EE",
    ip: "192.168.1.173",
  });
  new DhcpStaticLease(scope, "lease_201", {
    provider: router,
    mac: "38:9B:73:B5:B7:F2",
    ip: "192.168.1.201",
  });
  new DhcpStaticLease(scope, "jerred_desktop", {
    provider: router,
    mac: "60:CF:84:79:0A:C7",
    ip: "192.168.1.170",
    hostname: "Jerred-Desktop",
  });
}

function configureRouterPortForwards(
  scope: Construct,
  router: AsuswrtProvider,
): void {
  new PortForward(scope, "mario_kart_http", {
    provider: router,
    name: "Arcade HTTP",
    protocol: "TCP",
    externalPort: "80",
    internalIp: "192.168.1.81",
    internalPort: "30080",
  });
  new PortForward(scope, "mario_kart_https", {
    provider: router,
    name: "Arcade HTTPS",
    protocol: "TCP",
    externalPort: "443",
    internalIp: "192.168.1.81",
    internalPort: "30443",
  });
  new PortForward(scope, "plex", {
    provider: router,
    name: "Plex",
    protocol: "TCP",
    externalPort: "32400",
    internalIp: "192.168.1.81",
    internalPort: "32400",
  });
  // Java's public port is TCP 25565, including the ts-mc.net SRV.
  // The cluster NodePort stays 30000; the router translates 25565 to it.
  // There is no public TCP 30000 forward.
  new PortForward(scope, "minecraft_java", {
    provider: router,
    name: "Minecraft Java",
    protocol: "TCP",
    externalPort: "25565",
    internalIp: "192.168.1.81",
    internalPort: "30000",
  });
  new PortForward(scope, "minecraft_tsmc_bedrock", {
    provider: router,
    name: "The Storm Bedrock",
    protocol: "UDP",
    externalPort: "30004",
    internalIp: "192.168.1.81",
    internalPort: "30004",
  });
  // Saved servers on public 30004. Remove both 30004 forwards after 14 days
  // with no connections to that port. NetherNet signaling is the TCP half.
  new PortForward(scope, "minecraft_tsmc_bedrock_signaling", {
    provider: router,
    name: "The Storm Bedrock signaling",
    protocol: "TCP",
    externalPort: "30004",
    internalIp: "192.168.1.81",
    internalPort: "30004",
  });
  // Bedrock has no SRV record. A blank port field is UDP 19132, and
  // NetherNet signaling is TCP on that same port. Both reach NodePort 30004.
  new PortForward(scope, "minecraft_tsmc_bedrock_default", {
    provider: router,
    name: "The Storm Bedrock default",
    protocol: "UDP",
    externalPort: "19132",
    internalIp: "192.168.1.81",
    internalPort: "30004",
  });
  new PortForward(scope, "minecraft_tsmc_bedrock_default_signaling", {
    provider: router,
    name: "The Storm Bedrock default signaling",
    protocol: "TCP",
    externalPort: "19132",
    internalIp: "192.168.1.81",
    internalPort: "30004",
  });
  // Same gameplay socket, published on the native port. The cluster
  // NodePort stays 30005. There is no public UDP 30005 forward.
  new PortForward(scope, "minecraft_tsmc_bedrock_gameplay", {
    provider: router,
    name: "The Storm Bedrock gameplay",
    protocol: "UDP",
    externalPort: "19133",
    internalIp: "192.168.1.81",
    internalPort: "30005",
  });
  // Simple Voice Chat proximity and group voice (UDP 24454 -> NodePort 30006).
  // Clients reach mc.ts-mc.net:24454 (IPv4-only).
  new PortForward(scope, "minecraft_tsmc_voicechat", {
    provider: router,
    name: "The Storm Voice Chat",
    protocol: "UDP",
    externalPort: "24454",
    internalIp: "192.168.1.81",
    internalPort: "30006",
  });
  // IW4x dedicated server on Jerred-Desktop. Port 28961 avoids colliding
  // with a local IW4x client binding default 28960 on the same host; TCP
  // serves IW4x's built-in HTTP mod/usermap downloads.
  new PortForward(scope, "iw4x_udp", {
    provider: router,
    name: "IW4x UDP",
    protocol: "UDP",
    externalPort: "28961",
    internalIp: "192.168.1.170",
    internalPort: "28961",
  });
  new PortForward(scope, "iw4x_tcp", {
    provider: router,
    name: "IW4x TCP",
    protocol: "TCP",
    externalPort: "28961",
    internalIp: "192.168.1.170",
    internalPort: "28961",
  });
}

function configureRouterWireless(
  scope: Construct,
  router: AsuswrtProvider,
): void {
  // wpa_passphrase is intentionally omitted everywhere: it is write-only and
  // would hide drift, so the PSK stays out-of-band.
  new WirelessNetwork(scope, "wl0", {
    provider: router,
    band: 0,
    enabled: true,
    ssid: "Jerred",
    authMode: "psk2sae",
    crypto: "aes",
    mfp: 1,
    channel: 6,
    bandwidth: 1,
    bandwidth160: false,
    acsDfs: false,
    hidden: false,
    apIsolate: false,
    wifi6Enabled: true,
    roamingRssi: 0,
    txPower: 100,
    countryCode: "US",
    beaconInterval: 100,
    dtimInterval: 1,
    beamforming: true,
    implicitBeamforming: false,
    muMimo: true,
    mboEnabled: false,
    macFilterMode: "disabled",
  });
  new WirelessNetwork(scope, "wl1", {
    provider: router,
    band: 1,
    enabled: true,
    ssid: "Jerred",
    authMode: "psk2sae",
    crypto: "aes",
    mfp: 1,
    channel: 149,
    bandwidth: 3,
    bandwidth160: false,
    acsDfs: true,
    hidden: false,
    apIsolate: false,
    wifi6Enabled: true,
    roamingRssi: 0,
    txPower: 100,
    countryCode: "US",
    beaconInterval: 100,
    dtimInterval: 1,
    beamforming: true,
    implicitBeamforming: false,
    muMimo: true,
    mboEnabled: false,
    macFilterMode: "disabled",
  });
}
