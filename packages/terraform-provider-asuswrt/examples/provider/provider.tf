terraform {
  required_providers {
    asuswrt = {
      source = "shepherdjerred/asuswrt"
    }
  }
}

provider "asuswrt" {
  host     = "192.168.1.1"
  username = "admin"
  password = var.router_password
}

variable "router_password" {
  type      = string
  sensitive = true
}

variable "wifi_password" {
  type      = string
  sensitive = true
}

resource "asuswrt_system" "router" {
  hostname     = "MyRouter"
  timezone     = "EST5EDT,M3.2.0,M11.1.0"
  ntp_server_0 = "pool.ntp.org"
  ntp_server_1 = "time.nist.gov"
}

resource "asuswrt_ipv6" "router" {
  service                = "6rd"
  sixrd_dhcp             = false
  sixrd_router           = "205.171.2.64"
  sixrd_prefix           = "2602::"
  sixrd_prefix_length    = 24
  sixrd_ipv4_mask_length = 0
  tunnel_mtu             = 1480
  tunnel_ttl             = 255
  radvd                  = true
  firewall_enabled       = true
}

resource "asuswrt_wan" "router" {
  enabled      = true
  proto        = "dhcp"
  mtu          = 1500
  nat_enabled  = true
  dns_auto     = false
  dns_1        = "1.1.1.1"
  dns_2        = "1.0.0.1"
  upnp_enabled = false
}

resource "asuswrt_lan" "router" {
  proto               = "static"
  ip_address          = "192.168.1.1"
  netmask             = "255.255.255.0"
  stp_enabled         = true
  dhcp_enabled        = true
  dhcp_start          = "192.168.1.2"
  dhcp_end            = "192.168.1.254"
  dhcp_lease_seconds  = 86400
  dhcp_static_enabled = true
}

resource "asuswrt_firewall" "router" {
  enabled                 = true
  dos_protection          = false
  log_mode                = "none"
  respond_wan_ping        = false
  port_forwarding_enabled = true
}

resource "asuswrt_admin" "router" {
  http_enable    = 1
  https_lan_port = 8443
  sshd_enable    = 0
  wps_enabled    = false
}

resource "asuswrt_dhcp_static_lease" "server" {
  mac      = "AA:BB:CC:DD:EE:FF"
  ip       = "192.168.1.100"
  hostname = "homeserver"
}

resource "asuswrt_wireless_network" "wifi_5ghz" {
  band           = 1
  ssid           = "MyNetwork-5G"
  auth_mode      = "psk2sae"
  crypto         = "aes"
  wpa_passphrase = var.wifi_password
  channel        = 0
  bandwidth      = 4
  hidden         = false
}

resource "asuswrt_port_forward" "http" {
  name          = "HTTP"
  protocol      = "tcp"
  external_port = "80"
  internal_ip   = "192.168.1.100"
  internal_port = "80"
}

data "asuswrt_nvram" "firmware" {
  key = "firmver"
}

output "firmware_version" {
  value = data.asuswrt_nvram.firmware.value
}
