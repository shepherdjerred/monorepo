// Package client provides an HTTP client for the Asuswrt-Merlin router API.
package client

// Service restart constants for rc_service parameter.
const (
	ServiceDNSMasq   = "restart_dnsmasq"
	ServiceFirewall  = "restart_firewall"
	ServiceWireless  = "restart_wireless"
	ServiceTime      = "restart_time"
	ServiceNet       = "restart_net"
	ServiceNetAndPhy = "restart_net_and_phy" // used by the LAN page for lan_hostname
	ServiceWAN       = "restart_wan"
	ServiceHTTPD     = "restart_httpd"
	ServiceSSH       = "restart_sshd"
	ServiceUPnP      = "restart_upnp"
	ServiceCron      = "restart_cron"
	ServiceFTPSamba  = "restart_ftpsamba"
	ServiceDMS       = "restart_dms"
	ServiceDDNS      = "restart_ddns"
	ServiceLEDs      = "restart_leds"
	ServiceLogger    = "restart_logger"
	ServiceQoS       = "restart_qos"
)
