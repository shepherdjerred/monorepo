import type { Construct } from "constructs";
import { Admin } from "#generated/providers/asuswrt/admin/index.ts";
import { Lan } from "#generated/providers/asuswrt/lan/index.ts";
import type { AsuswrtProvider } from "#generated/providers/asuswrt/provider/index.ts";
import { System } from "#generated/providers/asuswrt/system/index.ts";
import { WirelessNetwork } from "#generated/providers/asuswrt/wireless-network/index.ts";

/** RT-AX88U @ 192.168.1.214 (access point, sw_mode=3, Merlin 388.11). */
export function configureApAx88u(
  scope: Construct,
  apAx88u: AsuswrtProvider,
): void {
  new System(scope, "ax88u", {
    provider: apAx88u,
    hostname: "RT-AX88U-9BA0", // NVRAM lan_hostname
    timezone: "PST8DST",
    ntpServer0: "pool.ntp.org",
  });
  new Lan(scope, "ax88u_lan", {
    provider: apAx88u,
    proto: "dhcp",
    ipAddress: "192.168.1.214",
    netmask: "255.255.255.0",
    gateway: "192.168.1.1",
    dnsAuto: true,
    stpEnabled: true,
  });
  new Admin(scope, "ax88u_admin", {
    provider: apAx88u,
    httpEnable: 2,
    httpLanPort: 80,
    httpsLanPort: 8443,
    httpAutoLogoutMinutes: 30,
    httpsCertSave: true,
    wanWebAccess: false,
    sshdEnable: 0,
    sshdPort: 22,
    sshdPasswordAuth: true,
    sshdPortForwarding: false,
    jffsEnabled: true,
    wpsEnabled: true,
    sambaEnabled: true,
    ftpEnabled: false,
    dlnaEnabled: false,
    ddnsEnabled: false,
    ledDisabled: false,
    logLevel: 7,
    consoleLogLevel: 5,
    rebootScheduleEnabled: false,
    rebootSchedule: "00000000000",
    qosEnabled: false,
    flowCacheDisabled: false,
    runnerDisabled: false,
    wireguardServerEnabled: false,
    wireguardClientEnabled: false,
    smartConnect: 0,
  });
  configureApAx88uWireless(scope, apAx88u);
}

function configureApAx88uWireless(
  scope: Construct,
  apAx88u: AsuswrtProvider,
): void {
  new WirelessNetwork(scope, "ax88u_wl0", {
    provider: apAx88u,
    band: 0,
    enabled: true,
    ssid: "Jerred",
    authMode: "psk2",
    crypto: "aes",
    mfp: 0,
    channel: 0,
    bandwidth: 0,
    bandwidth160: false,
    acsDfs: false,
    hidden: false,
    apIsolate: false,
    wifi6Enabled: true,
    roamingRssi: -70,
    txPower: 100,
    countryCode: "US",
    beaconInterval: 100,
    dtimInterval: 1,
    beamforming: true,
    implicitBeamforming: true,
    muMimo: true,
    mboEnabled: false,
    macFilterMode: "disabled",
  });
  new WirelessNetwork(scope, "ax88u_wl1", {
    provider: apAx88u,
    band: 1,
    enabled: true,
    ssid: "Jerred",
    authMode: "psk2",
    crypto: "aes",
    mfp: 0,
    channel: 0,
    bandwidth: 0,
    bandwidth160: true,
    acsDfs: true,
    hidden: false,
    apIsolate: false,
    wifi6Enabled: true,
    roamingRssi: -70,
    txPower: 100,
    countryCode: "US",
    beaconInterval: 100,
    dtimInterval: 1,
    beamforming: true,
    implicitBeamforming: true,
    muMimo: true,
    mboEnabled: false,
    macFilterMode: "disabled",
  });
}

/** RT-BE86U @ 192.168.1.2 (access point, sw_mode=3, Merlin 3006 SDN). */
export function configureApBe86u(
  scope: Construct,
  apBe86u: AsuswrtProvider,
): void {
  new System(scope, "be86u", {
    provider: apBe86u,
    hostname: "RT-BE86U-9E90", // NVRAM lan_hostname
    timezone: "PST8DST",
    ntpServer0: "pool.ntp.org",
    ntpServer1: "time.nist.gov",
  });
  new Lan(scope, "be86u_lan", {
    provider: apBe86u,
    proto: "dhcp",
    ipAddress: "192.168.1.2",
    netmask: "255.255.255.0",
    gateway: "192.168.1.1",
    dnsAuto: true,
    stpEnabled: true,
  });
  new Admin(scope, "be86u_admin", {
    provider: apBe86u,
    httpEnable: 2,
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
    wpsEnabled: true,
    sambaEnabled: true,
    ftpEnabled: false,
    dlnaEnabled: true,
    ddnsEnabled: false,
    logLevel: 6,
    consoleLogLevel: 5,
    rebootScheduleEnabled: false,
    rebootSchedule: "10000000300",
    qosEnabled: false,
    flowCacheDisabled: false,
    runnerDisabled: false,
    wireguardServerEnabled: false,
    wireguardClientEnabled: false,
    smartConnect: 0,
  });
  configureApBe86uWireless(scope, apBe86u);
}

function configureApBe86uWireless(
  scope: Construct,
  apBe86u: AsuswrtProvider,
): void {
  // On Merlin 3006 SDN, wl0/wl1 hold the hidden MAINBH backhaul SSID; omit
  // ssid/authMode/crypto/hidden on the root radios so only radio-level physics
  // are declared here, and manage the "Jerred" MAINFH fronthaul on wl0.1/wl1.1.
  new WirelessNetwork(scope, "be86u_wl0", {
    provider: apBe86u,
    band: 0,
    enabled: true,
    channel: 0,
    bandwidth: 0,
    bandwidth160: false,
    acsDfs: false,
    wifi6Enabled: true,
    wifi7Enabled: true,
    roamingRssi: -70,
    txPower: 100,
    countryCode: "US",
    beaconInterval: 100,
    dtimInterval: 1,
    beamforming: true,
    implicitBeamforming: false,
    muMimo: false,
    mboEnabled: false,
    macFilterMode: "disabled",
  });
  new WirelessNetwork(scope, "be86u_wl1", {
    provider: apBe86u,
    band: 1,
    enabled: true,
    channel: 0,
    bandwidth: 0,
    bandwidth160: true,
    acsDfs: true,
    wifi6Enabled: true,
    wifi7Enabled: true,
    roamingRssi: -70,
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
  new WirelessNetwork(scope, "be86u_wl0_1", {
    provider: apBe86u,
    band: 0,
    subunit: 1,
    enabled: true,
    bssEnabled: true,
    ssid: "Jerred",
    authMode: "psk2sae",
    crypto: "aes",
    mfp: 1,
    hidden: false,
    apIsolate: false,
    lanAccess: "off",
  });
  new WirelessNetwork(scope, "be86u_wl1_1", {
    provider: apBe86u,
    band: 1,
    subunit: 1,
    enabled: true,
    bssEnabled: true,
    ssid: "Jerred",
    authMode: "psk2sae",
    crypto: "aes",
    mfp: 1,
    hidden: false,
    apIsolate: false,
    lanAccess: "off",
  });
}
